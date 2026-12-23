import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { describe, expect, it } from 'vitest'
import type { Message } from '../src/models/provider.ts'

describe('CLI entry point', () => {
  it('streams two turns through a local mock HTTP service', async () => {
    const requests: Message[][] = []
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      const { messages } = JSON.parse(body) as { messages: Message[] }
      requests.push(messages)
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'answer ' + requests.length } }] }) + '\n\n')
      res.end('data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing server address')
      const child = spawn(process.execPath, ['src/cli/index.ts'], {
        env: { ...process.env, OPENAI_API_KEY: 'test', OPENAI_MODEL: 'mock', OPENAI_BASE_URL: 'http://127.0.0.1:' + address.port },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
      child.stdin.end('first\nsecond\n/exit\n')
      const timeout = setTimeout(() => child.kill(), 5000)
      try {
        const [exitCode] = await once(child, 'close')
        expect(stderr).toBe('')
        expect(exitCode).toBe(0)
        expect(stdout).toContain('answer 1\nanswer 2')
        expect(requests[1]?.slice(1)).toEqual([
          { role: 'user', content: 'first' },
          { role: 'assistant', content: 'answer 1' },
          { role: 'user', content: 'second' },
        ])
      } finally { clearTimeout(timeout) }
    } finally {
      server.close()
    }
  }, 10000)
})
