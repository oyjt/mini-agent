import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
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

describe('Coding CLI', () => {
  it('通过 Mock 模型读取工作区，并在非交互模式拒绝写入', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mini-agent-code-cli-'))
    await writeFile(join(directory, 'example.txt'), '示例代码')
    const requests: Array<{ messages: Array<Record<string, unknown>>; tools: Array<{ function: { name: string } }> }> = []
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      requests.push(JSON.parse(body))
      const calls = [
        { name: 'read_file', arguments: JSON.stringify({ path: 'example.txt' }) },
        { name: 'write_file', arguments: JSON.stringify({ path: 'new.txt', content: '不能写入' }) },
      ]
      const call = calls[requests.length - 1]
      const choice = call
        ? { delta: { tool_calls: [{ index: 0, id: 'c' + requests.length, function: call }] }, finish_reason: 'tool_calls' }
        : { delta: { content: '已完成只读检查，写入未授权' }, finish_reason: 'stop' }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end('data: ' + JSON.stringify({ choices: [choice] }) + '\n\ndata: [DONE]\n\n')
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('本地 Mock 地址不可用')
      const child = spawn(process.execPath, ['src/cli/index.ts', '--coding', '--workspace', directory, '检查文件'], {
        env: { ...process.env, OPENAI_API_KEY: 'mock', OPENAI_MODEL: 'mock', OPENAI_BASE_URL: 'http://127.0.0.1:' + address.port },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      child.stdin.end('yes\n')
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
      const timeout = setTimeout(() => child.kill(), 5000)
      try {
        expect((await once(child, 'close'))[0]).toBe(0)
        expect(requests[0]?.tools.map(tool => tool.function.name)).toContain('read_file')
        expect(JSON.parse(requests[1]?.messages.at(-1)?.content as string)).toMatchObject({ ok: true, value: { lines: [{ line: 1, text: '示例代码' }] } })
        expect(JSON.parse(requests[2]?.messages.at(-1)?.content as string)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' })
        expect(stdout).toContain('已完成只读检查，写入未授权')
        expect(stderr).toContain('用户未授权本次操作')
        await expect(readFile(join(directory, 'new.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
      } finally { clearTimeout(timeout) }
    } finally {
      server.close()
      await rm(directory, { recursive: true, force: true })
    }
  }, 10000)
})

describe('扩展 CLI 权限', () => {
  it('非交互输入 yes 也不能启动 MCP 服务', async () => {
    const child = spawn(process.execPath, ['src/cli/index.ts', '--coding', '--mcp-config', 'mcp.example.json', '测试'], {
      env: { ...process.env, OPENAI_API_KEY: 'mock-key', OPENAI_MODEL: 'mock', OPENAI_BASE_URL: 'http://127.0.0.1:1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    child.stdin.end('yes\n')
    const timeout = setTimeout(() => child.kill(), 8000)
    try {
      expect((await once(child, 'close'))[0]).toBe(1)
      expect(stderr).toContain('用户未授权本次操作')
    } finally { clearTimeout(timeout) }
  }, 10000)
})

describe('Advanced CLI', () => {
  it('使用 Mock HTTP 模型完成计划、独立子 Agent 调用和最终回填', async () => {
    const requests: Array<{ messages: Array<Record<string, unknown>>; tools: Array<{ function: { name: string } }> }> = []
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      requests.push(JSON.parse(body))
      const calls: Array<{ name: string; args: unknown } | undefined> = [
        { name: 'update_plan', args: { steps: [{ id: 'a', title: '计算', status: 'in_progress' }] } },
        { name: 'delegate_task', args: { role: 'review', task: '验证 27 × 34' } },
        { name: 'calculator', args: { operation: 'multiply', a: 27, b: 34 } },
        undefined,
        { name: 'update_plan', args: { steps: [{ id: 'a', title: '计算', status: 'completed' }] } },
      ]
      const index = requests.length - 1
      const call = calls[index]
      const choice = call
        ? { delta: { tool_calls: [{ index: 0, id: 'c' + index, function: { name: call.name, arguments: JSON.stringify(call.args) } }] }, finish_reason: 'tool_calls' }
        : { delta: { content: index === 3 ? '子任务结果 918' : '任务完成 918' }, finish_reason: 'stop' }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end('data: ' + JSON.stringify({ choices: [choice] }) + '\n\ndata: [DONE]\n\n')
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('本地 Mock 地址不可用')
      const child = spawn(process.execPath, ['src/cli/index.ts', '--coding', '--advanced', '--no-project-context', '--permissions', 'permissions.example.json', '规划并委派任务'], {
        env: { ...process.env, OPENAI_API_KEY: 'mock', OPENAI_MODEL: 'mock', OPENAI_BASE_URL: 'http://127.0.0.1:' + address.port },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = '', stderr = ''
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
      const timeout = setTimeout(() => child.kill(), 10000)
      try {
        expect((await once(child, 'close'))[0]).toBe(0)
        expect(requests).toHaveLength(6)
        expect(requests[2]?.tools.map(tool => tool.function.name)).toEqual(['calculator', 'current_time', 'list_files', 'read_file', 'search_files'])
        expect(requests[2]?.messages.at(-1)).toEqual({ role: 'user', content: '验证 27 × 34' })
        expect(JSON.parse(requests[3]?.messages.at(-1)?.content as string)).toMatchObject({ ok: true, value: { result: 918 } })
        expect(JSON.parse(requests[4]?.messages.at(-1)?.content as string)).toMatchObject({ ok: true, value: { summary: '子任务结果 918' } })
        expect(stderr).toContain('"status":"completed"')
        expect(stdout).toContain('任务完成 918')
      } finally { clearTimeout(timeout) }
    } finally { server.close() }
  }, 20000)
})
