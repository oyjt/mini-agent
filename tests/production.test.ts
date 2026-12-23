import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionStore, sessionScope } from '../src/production/store.ts'
import { ChatSession } from '../src/core/session.ts'
import { collectResponse, type ModelProvider } from '../src/models/provider.ts'
import { Workspace } from '../src/tools/coding/workspace.ts'
import { createSandboxSnapshot, runSandboxCommand, sandboxArgs } from '../src/production/sandbox.ts'
import { startWebServer } from '../src/web/server.ts'
import { evaluate } from '../src/production/eval.ts'

const mock: ModelProvider = {
  generate(request) { return collectResponse(this.stream(request)) },
  async *stream() { yield { type: 'text-delta', text: '测试回答' }; yield { type: 'finish', reason: 'stop' } },
}

describe('持久化与恢复', () => {
  let root: string
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'mini-agent-store-')) })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  it('保存已完成会话、计划，并在重启后恢复；系统指令不可替换', async () => {
    const session = new ChatSession(mock, '规则')
    for await (const _ of session.send('问题')) { /* 消费流 */ }
    const scope = sessionScope({ mode: 'test' })
    const store = await SessionStore.open(root, 'case', scope)
    const plan = [{ id: 'a', title: '验证', status: 'completed' as const }]
    try {
      await store.save({ history: session.history, plan })
      expect(await store.load()).toEqual({ history: session.history, plan })
      await expect(SessionStore.open(root, 'case', scope)).rejects.toThrow('另一个实例')
    } finally { await store.close() }
    const reopened = await SessionStore.open(root, 'case', scope)
    try {
      const saved = await reopened.load()
      const next = new ChatSession(mock, '规则')
      next.restore(saved?.history)
      expect(next.history).toEqual(session.history)
      expect(() => new ChatSession(mock, '不同规则').restore(saved?.history)).toThrow('系统指令不匹配')
      for await (const _ of next.send('继续')) { /* 消费流 */ }
      expect(next.history.at(-2)?.content).toBe('继续')
    } finally { await reopened.close() }
  })

  it('拒绝损坏、配置不匹配、越界 ID 与未完成工具消息链', async () => {
    await expect(SessionStore.open(root, '../bad', 'a')).rejects.toThrow('ID')
    const store = await SessionStore.open(root, 'test', 'a')
    try {
      await expect(store.save({ history: [{ role: 'user', content: 'x' }, { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'calculator', arguments: '{}' }] }] })).rejects.toThrow('恢复已完成')
      await store.save({ history: [{ role: 'system', content: '规则' }] })
    } finally { await store.close() }
    const different = await SessionStore.open(root, 'test', 'b')
    try { await expect(different.load()).rejects.toThrow('配置不匹配') } finally { await different.close() }
    await writeFile(join(root, 'test.json'), '{broken')
    const corrupt = await SessionStore.open(root, 'test', 'a')
    try { await expect(corrupt.load()).rejects.toThrow('损坏') } finally { await corrupt.close() }
  })

  it('工作区工具不能读取保存的会话', async () => {
    const folder = join(root, '.mini-agent-sessions')
    await mkdir(folder)
    await writeFile(join(folder, 'secret.json'), 'mock secret')
    await expect((await Workspace.create(root)).read('.mini-agent-sessions/secret.json')).rejects.toThrow('受保护')
  })
})

describe('Docker 沙箱边界', () => {
  let root: string
  let workspace: Workspace
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'mini-agent-test-sandbox-'))
    workspace = await Workspace.create(root)
    await writeFile(join(root, '.env'), 'MOCK_SECRET=hidden')
    await writeFile(join(root, 'demo.txt'), 'public text')
  })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  it('复制允许的普通文本文件，不传递受保护路径', async () => {
    const snapshot = await createSandboxSnapshot(workspace)
    try {
      expect(await readFile(join(snapshot.mount, 'demo.txt'), 'utf8')).toBe('public text')
      await expect(readFile(join(snapshot.mount, '.env'))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { await rm(snapshot.root, { recursive: true, force: true }) }
  })

  it('命令参数不能覆盖固定隔离选项；拒绝远程 Docker', () => {
    const args = sandboxArgs('unix:///var/run/docker.sock', 'mini-agent-test', '/tmp/snapshot', 'node', ['--privileged'])
    expect(args).toContain('--read-only')
    expect(args).toEqual(expect.arrayContaining(['--network','none','--cap-drop','ALL','--user','65534:65534','--pull','never']))
    expect(args.at(-1)).toBe('--privileged')
    expect(args.at(-2)).toBe('node:24-bookworm-slim')
    expect(() => sandboxArgs('ssh://remote', 'x', '/tmp/x', 'node', [])).toThrow('本机 Docker')
  })

  it('Docker 不可用时不回退到宿主命令', async () => {
    const runner = vi.fn().mockRejectedValue(new Error('Docker missing'))
    await expect(runSandboxCommand(workspace, 'node', ['--version'], 1000, undefined, runner)).rejects.toThrow('Docker 不可用')
    expect(runner).toHaveBeenCalledTimes(1)
    expect(runner.mock.calls[0]?.[0]).toBe('docker')
  })

  it.skipIf(process.env.RUN_DOCKER_SANDBOX_TEST !== '1')('真实 Docker 容器无法读取 .env 或写入工作区', async () => {
    const result = await runSandboxCommand(workspace, 'node', ['-e', 'const fs=require("node:fs"); console.log(fs.readFileSync("demo.txt","utf8")); console.log(fs.existsSync(".env")); try {fs.writeFileSync("demo.txt","x")}catch(e){console.log(e.code)}'], 20000)
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('public text')
    expect(result.stdout).toContain('false')
    expect(result.stdout).toMatch(/EROFS|EACCES/)
    expect(await readFile(join(root, 'demo.txt'), 'utf8')).toBe('public text')
  }, 40000)
})

describe('本地 Web 服务和评估', () => {
  it('同源请求流式返回，拒绝跨站请求并清空会话', async () => {
    const session = new ChatSession(mock, '规则')
    const app = await startWebServer({ session, model: 'mock' }, 0)
    try {
      const response = await fetch(app.url + '/')
      expect(response.status).toBe(200)
      expect(await response.text()).toContain('Mini Agent')
      const unauthorized = await fetch(app.url + '/api/chat', { method: 'POST', headers: { Origin: 'https://other.example', 'Content-Type': 'application/json' }, body: '{"message":"x"}' })
      expect(unauthorized.status).toBe(403)
      const answer = await fetch(app.url + '/api/chat', { method: 'POST', headers: { Origin: app.url, 'Content-Type': 'application/json' }, body: '{"message":"问题"}' })
      const events = (await answer.text()).trim().split('\n').map(line => JSON.parse(line))
      expect(events).toContainEqual({ type: 'text-delta', text: '测试回答' })
      expect(events.at(-1)).toMatchObject({ type: 'done' })
      const state = await (await fetch(app.url + '/api/state')).json()
      expect(state.messages).toEqual([{ role: 'user', content: '问题' }, { role: 'assistant', content: '测试回答' }])
      expect((await fetch(app.url + '/api/reset', { method: 'POST', headers: { Origin: app.url, 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(200)
      expect((await (await fetch(app.url + '/api/state')).json()).messages).toEqual([])
    } finally { await app.close() }
  })

  it('离线评估全部通过', async () => {
    const report = await evaluate()
    expect(report.passed).toBe(report.total)
    expect(report.total).toBeGreaterThan(3)
  })
})
