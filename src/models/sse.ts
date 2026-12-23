/** 跨任意字节边界解析 SSE 帧，包括被分割的 UTF-8 字符。 */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let data: string[] = []
  let completed = false

  function consumeLine(line: string): string | undefined {
    if (line === '') {
      if (!data.length) return
      const event = data.join('\n')
      data = []
      return event
    }
    if (line.startsWith(':')) return
    const colon = line.indexOf(':')
    const field = colon < 0 ? line : line.slice(0, colon)
    if (field !== 'data') return
    const value = colon < 0 ? '' : line.slice(colon + 1)
    data.push(value.startsWith(' ') ? value.slice(1) : value)
  }

  try {
    while (true) {
      const { value, done } = await reader.read()
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
      let match: RegExpExecArray | null
      while ((match = /\r\n|\r|\n/.exec(buffer))) {
        // 分块末尾的 CR 可能和下一块的 LF 组成 CRLF。
        if (!done && match[0] === '\r' && match.index === buffer.length - 1) break
        const event = consumeLine(buffer.slice(0, match.index))
        buffer = buffer.slice(match.index + match[0].length)
        if (event !== undefined) yield event
      }
      if (done) {
        completed = true
        // SSE 仅分发以空行结束的事件。
        break
      }
    }
  } finally {
    if (!completed) await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
