import { describe, expect, it } from 'vitest'
import { OpenAIProvider } from '../src/models/openai.ts'
import { readSse } from '../src/models/sse.ts'
import { ChatSession } from '../src/core/session.ts'
import type { ModelEvent, ModelProvider, ModelRequest } from '../src/models/provider.ts'
import { collectResponse } from '../src/models/provider.ts'

function frames(...data: string[]) {
  return data.map(value => 'data: ' + value + '\r\n\r\n').join('')
}

function bytes(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      // 逐字节切分，包括 CRLF 和多字节 Unicode 字符。
      for (const byte of new TextEncoder().encode(text)) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  })
}

function sse(text: string): Response {
  return new Response(bytes(text), { headers: { 'Content-Type': 'text/event-stream' } })
}

function provider(fetchImpl: typeof fetch, extra: { includeUsage?: boolean } = {}) {
  return new OpenAIProvider({ apiKey: 'test-key', model: 'mock-model', fetch: fetchImpl, ...extra })
}

async function collect<T>(events: AsyncIterable<T>): Promise<T[]> {
  const output: T[] = []
  for await (const event of events) output.push(event)
  return output
}

describe('SSE 解析', () => {
  it('处理分片 UTF-8、CRLF、注释和多行 data，忽略未结束的事件', async () => {
    expect(await collect(readSse(bytes(': heartbeat\r\ndata: 你好\r\ndata: world\r\n\r\ndata: [DONE]\n\ndata: truncated'))))
      .toEqual(['你好\nworld', '[DONE]'])
  })
})

describe('OpenAI 传输层', () => {
  const stream = frames(
    JSON.stringify({ choices: [{ delta: { content: '你' } }] }),
    JSON.stringify({ choices: [{ delta: { content: '好' }, finish_reason: 'stop' }] }),
    JSON.stringify({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }),
    '[DONE]',
  )

  it('发送消息并合并流响应与用量', async () => {
    const p = provider(async (url, init) => {
      expect(String(url)).toBe('https://api.openai.com/v1/chat/completions')
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-key')
      expect(init?.redirect).toBe('error')
      expect(JSON.parse(String(init?.body))).toEqual({
        model: 'mock-model', messages: [{ role: 'user', content: 'hi' }],
        stream: true, stream_options: { include_usage: true },
      })
      return sse(stream)
    }, { includeUsage: true })
    expect(await p.generate({ messages: [{ role: 'user', content: 'hi' }] })).toEqual({
      message: { role: 'assistant', content: '你好' }, finishReason: 'stop',
      usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
    })
  })
  it('HTTP 错误不回显响应正文', async () => {
    const p = provider(async () => new Response('secret', { status: 401 }))
    await expect(p.generate({ messages: [] })).rejects.toThrow('HTTP 401')
  })
  it('拒绝格式错误、中断以及提前结束的流', async () => {
    for (const content of [frames('{'), frames(JSON.stringify({ choices: [{ delta: { content: 'partial' } }] })), frames('[DONE]')]) {
      await expect(provider(async () => sse(content)).generate({ messages: [] })).rejects.toThrow()
    }
  })
  it('拒绝非 SSE 响应', async () => {
    await expect(provider(async () => new Response('{}')).generate({ messages: [] })).rejects.toThrow('预期模型返回 SSE 流')
  })
  it('将取消信号传递给传输层', async () => {
    const signal = new AbortController()
    const p = provider(async (_url, init) => {
      signal.abort(new Error('cancelled in test'))
      init?.signal?.throwIfAborted()
      return sse(stream)
    })
    await expect(p.generate({ messages: [], signal: signal.signal })).rejects.toThrow('cancelled in test')
  })
  it('要求显式配置模型与安全的服务地址', () => {
    expect(() => new OpenAIProvider({ apiKey: 'test', model: '' })).toThrow('OPENAI_MODEL')
    expect(() => new OpenAIProvider({ apiKey: 'test', model: 'm', baseUrl: 'http://remote.example/v1' })).toThrow('HTTPS')
  })
})

describe('ChatSession', () => {
  function mock(events: (request: ModelRequest) => AsyncIterable<ModelEvent>): ModelProvider {
    return { stream: events, generate: request => collectResponse(events(request)) }
  }
  it('保存完整轮次且清空后保留系统提示', async () => {
    const requests: ModelRequest[] = []
    const session = new ChatSession(mock(async function* (request) {
      requests.push(request)
      yield { type: 'text-delta', text: 'ok' }
      yield { type: 'finish', reason: 'stop' }
    }), 'system')
    await collect(session.send('first'))
    await collect(session.send('second'))
    expect(requests[1]?.messages).toEqual([
      { role: 'system', content: 'system' },
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'second' },
    ])
    expect(session.history).toHaveLength(5)
    session.reset()
    expect(session.history).toEqual([{ role: 'system', content: 'system' }])
  })
  it('失败或放弃的轮次不提交，并释放运行状态', async () => {
    const session = new ChatSession(mock(async function* () {
      yield { type: 'text-delta', text: 'partial' }
      throw new Error('network error')
    }))
    await expect(collect(session.send('first'))).rejects.toThrow('network error')
    expect(session.history).toHaveLength(1)
    const pending = session.send('abandon')
    await pending.next()
    await expect(collect(session.send('concurrent'))).rejects.toThrow('已有一轮对话')
    await pending.return(undefined)
    expect(session.history).toHaveLength(1)
    await expect(collect(session.send('again'))).rejects.toThrow('network error')
  })
  it('取消的轮次不提交', async () => {
    const abort = new AbortController()
    const session = new ChatSession(mock(async function* () {
      yield { type: 'text-delta', text: 'partial' }
      abort.abort()
      yield { type: 'finish', reason: 'stop' }
    }))
    await expect(collect(session.send('cancel', abort.signal))).rejects.toThrow()
    expect(session.history).toHaveLength(1)
  })
})
