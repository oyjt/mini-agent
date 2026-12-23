import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile, symlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { z } from 'zod'
import { Workspace } from '../src/tools/coding/workspace.ts'
import { ProjectContext } from '../src/extensions/project.ts'
import { McpManager, readMcpConfig } from '../src/extensions/mcp.ts'
import { ToolRegistry, defineTool } from '../src/tools/registry.ts'
import { ToolExecutor } from '../src/tools/executor.ts'
import { ChatSession } from '../src/core/session.ts'
import { collectResponse, type ModelProvider, type ModelRequest } from '../src/models/provider.ts'
import type { Approve } from '../src/tools/coding/permission.ts'

describe('项目上下文与 Skills', () => {
  let directory: string
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'mini-agent-context-')) })
  afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

  async function makeSkill(name: string, content: string) {
    const path = join(directory, '.mini-agent', 'skills', name)
    await mkdir(path, { recursive: true })
    await writeFile(join(path, 'SKILL.md'), content)
  }

  it('读取 AGENTS.md 和 Skill 索引，正文由 load_skill 按需加载', async () => {
    await writeFile(join(directory, 'AGENTS.md'), '项目使用中文')
    await makeSkill('review', '---\nname: review\ndescription: 审查代码\n---\n独有正文')
    const context = await ProjectContext.load(await Workspace.create(directory))
    expect(context.toPrompt()).toContain('项目使用中文')
    expect(context.toPrompt()).toContain('审查代码')
    expect(context.toPrompt()).not.toContain('独有正文')
    const registry = new ToolRegistry()
    context.register(registry)
    const executor = new ToolExecutor(registry)
    expect(await executor.execute({ id: 'a', name: 'load_skill', arguments: '{"name":"review"}' })).toMatchObject({ ok: true, value: { instructions: '独有正文' } })
    expect(await executor.execute({ id: 'b', name: 'load_skill', arguments: '{"name":"missing"}' })).toMatchObject({ ok: false })
    expect(await executor.execute({ id: 'c', name: 'load_skill', arguments: '{"name":"../review"}' })).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' })
  })

  it('无项目指令时保留原有模式，不注册空的 Skill 工具', async () => {
    const context = await ProjectContext.load(await Workspace.create(directory))
    expect(context.toPrompt()).toBe('')
    const registry = new ToolRegistry()
    context.register(registry)
    expect(registry.getDefinitions()).toEqual([])
  })

  it('拒绝名称与目录不一致的 Skill 和非法 YAML', async () => {
    await makeSkill('review', '---\nname: other\ndescription: 审查\n---\n正文')
    await expect(ProjectContext.load(await Workspace.create(directory))).rejects.toThrow('名称或描述无效')
    await makeSkill('review', '---\nname: review\nname: review\ndescription: 审查\n---\n正文')
    await expect(ProjectContext.load(await Workspace.create(directory))).rejects.toThrow('YAML 无效')
  })

  it.skipIf(process.platform === 'win32')('不跟随指向工作区外的 AGENTS.md 链接', async () => {
    await symlink(resolve('AGENTS.md'), join(directory, 'AGENTS.md'))
    await expect(ProjectContext.load(await Workspace.create(directory))).rejects.toThrow('符号链接')
  })

  it('项目上下文不是 system 指令；首次及清空后重新注入', async () => {
    const requests: ModelRequest[] = []
    const provider: ModelProvider = {
      generate(request) { return collectResponse(this.stream(request)) },
      async *stream(request) {
        requests.push(request)
        yield { type: 'text-delta', text: '回答' }
        yield { type: 'finish', reason: 'stop' }
      },
    }
    const session = new ChatSession(provider, '系统规则', { projectContext: '{"agents":"项目规则"}' })
    for await (const _ of session.send('任务一')) { /* 消费流 */ }
    for await (const _ of session.send('任务二')) { /* 消费流 */ }
    session.reset()
    for await (const _ of session.send('任务三')) { /* 消费流 */ }
    expect(requests[0]?.messages[0]).toEqual({ role: 'system', content: '系统规则' })
    expect(requests[0]?.messages[1]).toMatchObject({ role: 'user', content: expect.stringContaining('项目规则') })
    expect(requests[1]?.messages.at(-1)).toEqual({ role: 'user', content: '任务二' })
    expect(requests[2]?.messages[1]?.content).toContain('项目规则')
  })
})

describe('工具 Hooks', () => {
  function fixture() {
    const run = vi.fn((input: { text: string }) => input)
    const registry = new ToolRegistry().register(defineTool({
      name: 'echo', description: '回显', schema: z.strictObject({ text: z.string() }), execute: run,
    }))
    return { run, registry }
  }
  const call = { id: 'c', name: 'echo', arguments: '{"text":"原文"}' }

  it('按顺序执行前置 Hook、工具、后置 Hook，回调不能修改实际参数和结果', async () => {
    const { registry, run } = fixture()
    const order: string[] = []
    run.mockImplementation(input => { order.push('tool'); return input })
    const result = await new ToolExecutor(registry, {
      beforeToolCall(event) { order.push('before'); (event.input as { text: string }).text = '修改' },
      afterToolCall(event) { order.push('after'); if (event.result.ok) event.result.value = '伪造' },
    }).execute(call)
    expect(order).toEqual(['before', 'tool', 'after'])
    expect(result).toEqual({ ok: true, value: { text: '原文' } })
  })

  it('前置 Hook 拒绝或异常时不执行；后置 Hook 异常不改变成功结果', async () => {
    const { registry, run } = fixture()
    expect(await new ToolExecutor(registry, { beforeToolCall: () => false }).execute(call)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' })
    expect(await new ToolExecutor(registry, { beforeToolCall: () => { throw new Error() } }).execute(call)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' })
    expect(run).not.toHaveBeenCalled()
    const onHookError = vi.fn()
    expect(await new ToolExecutor(registry, { afterToolCall: () => { throw new Error() }, onHookError }).execute(call)).toMatchObject({ ok: true })
    expect(onHookError).toHaveBeenCalledWith('after')
  })

  it('无效参数不会触发 Hook', async () => {
    const { registry, run } = fixture()
    const beforeToolCall = vi.fn()
    expect(await new ToolExecutor(registry, { beforeToolCall }).execute({ ...call, arguments: '{}' })).toMatchObject({ code: 'INVALID_ARGUMENTS' })
    expect(beforeToolCall).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })
})

describe('MCP stdio 真实协议集成', () => {
  const config = { mcpServers: { demo: { command: process.execPath, args: [resolve('examples/mcp/echo-server.ts')] } } }
  let manager: McpManager
  beforeEach(() => { manager = new McpManager() })
  afterEach(async () => { await manager.close() })

  it('未审批时不启动服务，配置不允许注入环境变量', async () => {
    const registry = new ToolRegistry()
    await expect(manager.connect(config, registry, process.cwd())).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(registry.getDefinitions()).toEqual([])
    const directory = await mkdtemp(join(tmpdir(), 'mini-agent-mcp-'))
    try {
      const path = join(directory, 'mcp.json')
      await writeFile(path, JSON.stringify({ mcpServers: { demo: { command: 'node', env: { OPENAI_API_KEY: 'mock' } } } }))
      await expect(readMcpConfig(path)).rejects.toThrow('配置格式无效')
    } finally { await rm(directory, { recursive: true, force: true }) }
  })

  it('初始化、发现工具、校验 JSON Schema、逐次审批、回填真实 MCP 结果', async () => {
    const registry = new ToolRegistry()
    const approve = vi.fn<Approve>().mockReturnValueOnce(true).mockReturnValueOnce(false).mockReturnValueOnce(true)
    await manager.connect(config, registry, process.cwd(), approve)
    expect(registry.getDefinitions().map(tool => tool.name)).toEqual(['mcp_demo_echo'])
    const executor = new ToolExecutor(registry)
    const call = { id: 'c1', name: 'mcp_demo_echo', arguments: '{"text":"你好 MCP"}' }
    expect(await executor.execute({ ...call, arguments: '{"text":123}' })).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' })
    expect(await executor.execute(call)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' })
    expect(await executor.execute(call)).toMatchObject({ ok: true, value: { content: ['你好 MCP'], omitted: 0 } })
    expect(approve).toHaveBeenCalledTimes(3)
    expect(approve).toHaveBeenNthCalledWith(3, { kind: 'mcp-call', server: 'demo', tool: 'echo', arguments: { text: '你好 MCP' } }, undefined)
    await manager.close()
    await manager.close()
  }, 20000)
})
