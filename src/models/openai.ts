import type { ModelEvent, ModelProvider, ModelRequest, ModelResponse } from './provider.ts'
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

interface Chunk {
  error?: unknown
  choices?: Array<{ delta?: { content?: string | null }; finish_reason?: string | null }>
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null
}

/** OpenAI Chat Completions-compatible transport. No Agent framework is involved. */
export class OpenAIProvider implements ModelProvider {
  private readonly options: Options
  private readonly endpoint: URL

  constructor(options: Options) {
    if (!options.apiKey.trim()) throw new Error('OPENAI_API_KEY is required')
    if (!options.model.trim()) throw new Error('OPENAI_MODEL is required')
    const url = new URL(options.baseUrl ?? 'https://api.openai.com/v1')
    if (url.username || url.password || url.search || url.hash) throw new Error('Invalid base URL')
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
      throw new Error('Base URL must use HTTPS (HTTP is allowed only on loopback)')
    }
    url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions'
    const timeout = options.timeoutMs ?? 120_000
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2_147_483_647) throw new Error('Invalid timeout')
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
        messages: request.messages,
        stream: true,
        ...(this.options.includeUsage ? { stream_options: { include_usage: true } } : {}),
      }),
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      // Do not echo the provider body; it may include sensitive request data.
      throw new Error('Model request failed (HTTP ' + response.status + ')')
    }
    if (!response.body) throw new Error('Model response had no stream')
    if (!(response.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream')) {
      await response.body.cancel().catch(() => {})
      throw new Error('Expected an SSE model response')
    }

    let finishReason: string | undefined
    for await (const data of readSse(response.body)) {
      signal.throwIfAborted()
      if (data === '[DONE]') {
        if (!finishReason) throw new Error('Model stream ended without a finish reason')
        yield { type: 'finish', reason: finishReason }
        return
      }
      let chunk: Chunk
      try {
        chunk = JSON.parse(data) as Chunk
      } catch {
        throw new Error('Invalid model stream JSON')
      }
      if (!chunk || typeof chunk !== 'object' || chunk.error) throw new Error('Model stream returned an error')
      const choice = chunk.choices?.[0]
      if (typeof choice?.delta?.content === 'string' && choice.delta.content) {
        yield { type: 'text-delta', text: choice.delta.content }
      }
      if (typeof choice?.finish_reason === 'string') finishReason = choice.finish_reason
      const usage = chunk.usage
      if (typeof usage?.prompt_tokens === 'number' && typeof usage.completion_tokens === 'number' && typeof usage.total_tokens === 'number') {
        yield { type: 'usage', usage: { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens, totalTokens: usage.total_tokens } }
      }
    }
    throw new Error('Model stream interrupted before [DONE]')
  }
}
