import type { Message, ModelEvent, ModelProvider, ModelRequest, ModelResponse, ToolCall } from './provider.ts'
import { collectResponse } from './provider.ts'
import { readSse } from './sse.ts'

interface Options {
  apiKey: string
  model: string
  baseUrl?: string
  timeoutMs?: number
  includeUsage?: boolean
  fetch?: typeof globalThis.fetch
}

interface ToolDelta {
  index: number
  id?: string
  type?: string
  function?: { name?: string; arguments?: string }
}

interface Chunk {
  error?: unknown
  choices?: Array<{ delta?: { content?: string | null; tool_calls?: ToolDelta[] }; finish_reason?: string | null }>
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null
}

/** 将内部消息转换为 Chat Completions 的传输结构。 */
function toWireMessage(message: Message) {
  if (message.role === 'tool') {
    return { role: message.role, content: message.content, tool_call_id: message.toolCallId }
  }
  if (message.role === 'assistant' && message.toolCalls?.length) {
    return {
      role: 'assistant',
      content: message.content || null,
      tool_calls: message.toolCalls.map(call => ({
        id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments },
      })),
    }
  }
  return { role: message.role, content: message.content }
}

/** OpenAI Chat Completions 兼容传输层，不依赖 Agent 框架。 */
export class OpenAIProvider implements ModelProvider {
  private readonly options: Options
  private readonly endpoint: URL

  constructor(options: Options) {
    if (!options.apiKey.trim()) throw new Error('请配置 OPENAI_API_KEY')
    if (!options.model.trim()) throw new Error('请配置 OPENAI_MODEL')
    const url = new URL(options.baseUrl ?? 'https://api.openai.com/v1')
    if (url.username || url.password || url.search || url.hash) throw new Error('模型服务地址无效')
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
      throw new Error('模型服务地址必须使用 HTTPS（本地回环地址可使用 HTTP）')
    }
    url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions'
    const timeout = options.timeoutMs ?? 120_000
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2_147_483_647) throw new Error('超时时间无效')
    this.options = { ...options, timeoutMs: timeout }
    this.endpoint = url
  }

  generate(request: ModelRequest): Promise<ModelResponse> {
    return collectResponse(this.stream(request))
  }

  async *stream(request: ModelRequest): AsyncGenerator<ModelEvent> {
    const timeout = AbortSignal.timeout(this.options.timeoutMs!)
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout
    const response = await (this.options.fetch ?? fetch)(this.endpoint, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + this.options.apiKey,
        'content-type': 'application/json',
        accept: 'text/event-stream',
      },
      redirect: 'error',
      signal,
      body: JSON.stringify({
        model: this.options.model,
        messages: request.messages.map(toWireMessage),
        stream: true,
        ...(this.options.includeUsage ? { stream_options: { include_usage: true } } : {}),
        ...(request.tools?.length ? {
          tools: request.tools.map(tool => ({
            type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
          })),
          tool_choice: 'auto',
        } : {}),
      }),
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      // 不输出供应商错误正文，避免泄露请求中的敏感数据。
      throw new Error('模型请求失败（HTTP ' + response.status + '）')
    }
    if (!response.body) throw new Error('模型响应没有流数据')
    if (!(response.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream')) {
      await response.body.cancel().catch(() => {})
      throw new Error('预期模型返回 SSE 流')
    }

    let finishReason: string | undefined
    const calls = new Map<number, ToolCall>()
    for await (const data of readSse(response.body)) {
      signal.throwIfAborted()
      if (data === '[DONE]') {
        if (!finishReason) throw new Error('模型流未返回结束原因')
        if ((finishReason === 'tool_calls') !== Boolean(calls.size)) throw new Error('模型工具调用协议不完整')
        for (const [, call] of [...calls].sort(([a], [b]) => a - b)) {
          if (!call.id || !call.name) throw new Error('工具调用缺少 ID 或名称')
          yield { type: 'tool-call', call }
        }
        yield { type: 'finish', reason: finishReason }
        return
      }
      let chunk: Chunk
      try { chunk = JSON.parse(data) as Chunk }
      catch { throw new Error('模型流 JSON 格式无效') }
      if (!chunk || typeof chunk !== 'object' || chunk.error) throw new Error('模型流返回错误')
      const choice = chunk.choices?.[0]
      if (typeof choice?.delta?.content === 'string' && choice.delta.content) {
        yield { type: 'text-delta', text: choice.delta.content }
      }
      // 同一调用的 ID、名称、JSON 参数可能分散在多个 SSE 帧中。
      for (const delta of choice?.delta?.tool_calls ?? []) {
        if (!Number.isInteger(delta.index) || delta.index < 0 || delta.index >= 32 || (delta.type && delta.type !== 'function')) {
          throw new Error('工具调用索引或类型无效')
        }
        const current = calls.get(delta.index) ?? { id: '', name: '', arguments: '' }
        for (const value of [delta.id, delta.function?.name, delta.function?.arguments]) {
          if (value !== undefined && typeof value !== 'string') throw new Error('工具调用字段无效')
        }
        current.id += delta.id ?? ''
        current.name += delta.function?.name ?? ''
        current.arguments += delta.function?.arguments ?? ''
        if (current.arguments.length > 16384 || current.id.length > 256 || current.name.length > 64) {
          throw new Error('工具调用超过长度限制')
        }
        calls.set(delta.index, current)
      }
      if (typeof choice?.finish_reason === 'string') finishReason = choice.finish_reason
      const usage = chunk.usage
      if (typeof usage?.prompt_tokens === 'number' && typeof usage.completion_tokens === 'number' && typeof usage.total_tokens === 'number') {
        yield { type: 'usage', usage: { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens, totalTokens: usage.total_tokens } }
      }
    }
    throw new Error('模型流在 [DONE] 前中断')
  }
}
