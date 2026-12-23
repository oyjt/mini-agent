import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Message } from '../src/models/provider.ts'

describe('CLI 入口', () => {
  it('通过本地 Mock HTTP 服务完成两轮文本对话', async () => {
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
      const child = spawn(process.execPath, ['src/cli/index.ts', '--chat-only'], {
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

describe('自动加载 .env 与工具调用', () => {
  it('从隔离目录加载配置，并通过真实 CLI 与 Mock HTTP 完成工具循环', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mini-agent-env-'))
    const requests: Array<{ messages: Array<Record<string, unknown>>; model: string }> = []
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      requests.push(JSON.parse(body))
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const chunk = requests.length === 1
        ? { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'calculator', arguments: '{"operation":"multiply","a":27,"b":34}' } }] }, finish_reason: 'tool_calls' }] }
        : { choices: [{ delta: { content: '结果：918' }, finish_reason: 'stop' }] }
      res.end('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n')
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('本地 Mock 地址不可用')
      await writeFile(join(directory, '.env'), [
        'OPENAI_API_KEY=mock-key',
        'OPENAI_MODEL=from-dotenv',
        'OPENAI_BASE_URL=http://127.0.0.1:' + address.port,
      ].join('\n'))
      const env = { ...process.env }
      delete env.OPENAI_API_KEY
      delete env.OPENAI_MODEL
      delete env.OPENAI_BASE_URL
      const child = spawn(process.execPath, ['--env-file-if-exists=.env', resolve('src/cli/index.ts'), '计算 27 × 34'], {
        cwd: directory, env, stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
      const timeout = setTimeout(() => child.kill(), 5000)
      try {
        const [code] = await once(child, 'close')
        expect(code).toBe(0)
        expect(stdout).toContain('结果：918')
        expect(stderr).toContain('calculator 执行成功')
        expect(requests[0]?.model).toBe('from-dotenv')
        expect(requests[1]?.messages.at(-1)).toEqual({ role: 'tool', tool_call_id: 'c1', content: '{"ok":true,"value":{"result":918}}' })
      } finally { clearTimeout(timeout) }
    } finally {
      server.close()
      await rm(directory, { recursive: true, force: true })
    }
  }, 10000)
})
