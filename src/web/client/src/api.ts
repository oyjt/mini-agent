import type { WebEvent, WebState } from '../../contracts.ts'

async function jsonState(response: Response): Promise<WebState> {
  const value = await response.json()
  if (!response.ok) throw new Error(typeof value.error === 'string' ? value.error : '请求失败')
  return value as WebState
}

export async function fetchState(): Promise<WebState> {
  return jsonState(await fetch('/api/state'))
}

export async function sessionAction(path: string, body: Record<string, unknown>): Promise<WebState> {
  return jsonState(await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }))
}

/** 解析 NDJSON，处理跨网络分片的 UTF-8 和事件；不读取原始工具参数。 */
export async function streamChat(sessionId: string, message: string, signal: AbortSignal, onEvent: (event: WebEvent) => void) {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, message }),
    signal,
  })
  if (!response.ok) {
    const value = await response.json().catch(() => ({}))
    throw new Error(value.error ?? '请求失败')
  }
  if (!response.body) throw new Error('未收到响应流')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) if (line.trim()) onEvent(JSON.parse(line) as WebEvent)
      if (done) break
    }
    if (buffer.trim()) onEvent(JSON.parse(buffer) as WebEvent)
  } finally {
    await reader.cancel().catch(() => {})
  }
}
