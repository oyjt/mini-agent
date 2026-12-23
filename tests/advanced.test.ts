import { describe, it, expect, vi } from 'vitest'
import { z } from 'zod'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ContextCompactor, contextSize } from '../src/advanced/context.ts'
import { ChatSession } from '../src/core/session.ts'
import { PlanStore } from '../src/advanced/plan.ts'
import { SubagentRunner } from '../src/advanced/subagent.ts'
import { PermissionPolicy, readPolicy } from '../src/advanced/policy.ts'
import { combineToolHooks } from '../src/extensions/hooks.ts'
import { createCodingRegistry } from '../src/tools/coding/index.ts'
import { Workspace } from '../src/tools/coding/workspace.ts'
import { ToolRegistry, defineTool } from '../src/tools/registry.ts'
import { ToolExecutor } from '../src/tools/executor.ts'
import { createBuiltinRegistry } from '../src/tools/builtin.ts'
import { collectResponse, type Message, type ModelProvider, type ModelRequest } from '../src/models/provider.ts'

async function consume(session: ChatSession, text: string) {
  const events = []
  for await (const event of session.send(text)) events.push(event)
  return events
}

describe('上下文压缩', () => {
  const summarize = vi.fn<ModelProvider['generate']>(async () => ({
    message: { role: 'assistant', content: '已确定先修复文件，再测试；拒绝的命令未执行。' },
    finishReason: 'stop',
  }))

  it('压缩较早完整轮次，保留系统约束、项目参考资料与近期工具链', async () => {
    const provider: ModelProvider = { generate: summarize, async *stream() {} }
    const history: Message[] = [
      { role: 'system', content: '系统约束' },
      { role: 'user', content: '旧任务 ' + 'a'.repeat(1600) },
      { role: 'assistant', content: '旧结果 ' + 'b'.repeat(1600) },
      { role: 'user', content: '最近任务' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call1', name: 'calculator', arguments: '{}' }] },
      { role: 'tool', content: '{"ok":true}', toolCallId: 'call1' },
      { role: 'assistant', content: '近期结果' },
    ]
    const current: Message = { role: 'user', content: '下一步' }
    const result = await new ContextCompactor(provider, 4000).compact(history, current, '项目参考')
    expect(result.removedMessages).toBe(2)
    expect(result.history[0]).toEqual(history[0])
    expect(result.history[1]).toMatchObject({ role: 'user', content: expect.stringContaining('项目参考') })
    expect(result.history[1]?.content).toContain('拒绝的命令未执行')
    expect(result.history.slice(2)).toEqual(history.slice(3))
    expect(result.afterChars).toBeLessThan(result.beforeChars)
    expect(summarize.mock.calls.at(-1)?.[0].tools).toBeUndefined()
    expect(contextSize([...result.history, current])).toBeLessThan(4000)
  })

  it('新轮失败时不提交压缩，成功后替换旧历史并发出事件', async () => {
    let fail = false
    const provider: ModelProvider = {
      generate: summarize,
      async *stream() {
        if (fail) throw new Error('mock error')
        yield { type: 'text-delta', text: '回答' + 'a'.repeat(1600) }
        yield { type: 'finish', reason: 'stop' }
      },
    }
    const session = new ChatSession(provider, '系统规则', { maxContextChars: 4000 })
    await consume(session, '第一轮')
    await consume(session, '第二轮')
    const original = session.history
    fail = true
    await expect(consume(session, '第三轮')).rejects.toThrow('mock error')
    expect(session.history).toEqual(original)
    fail = false
    const events = await consume(session, '第三轮')
    expect(events.some(event => event.type === 'context-compacted')).toBe(true)
    expect(session.history[1]?.content).toContain('较早对话摘要')
    expect(session.history.at(-2)).toEqual({ role: 'user', content: '第三轮' })
  })

  it('不截断当前用户任务；拒绝生成带工具调用的摘要', async () => {
    const provider: ModelProvider = {
      async *stream() {},
      async generate() { return { message: { role: 'assistant', content: 'fake', toolCalls: [{ id: 'x', name: 'run_command', arguments: '{}' }] }, finishReason: 'tool_calls' } },
    }
    const compactor = new ContextCompactor(provider, 4000)
    await expect(compactor.compact([], { role: 'user', content: 'x'.repeat(5000) })).rejects.toThrow('当前请求超过')
    await expect(compactor.compact([{ role: 'user', content: 'x'.repeat(3500) }, { role: 'assistant', content: '答案' }], { role: 'user', content: '继续' })).rejects.toThrow('摘要生成失败')
  })
})

describe('计划状态', () => {
  it('创建、更新、读取、重置，阻止重复 ID 或同时多步进行中', async () => {
    const plan = new PlanStore()
    const registry = new ToolRegistry()
    plan.register(registry)
    const executor = new ToolExecutor(registry)
    const call = (steps: unknown) => executor.execute({ id: 'p', name: 'update_plan', arguments: JSON.stringify({ steps }) })
    const steps = [{ id: 'a', title: '读取代码', status: 'in_progress' }, { id: 'b', title: '测试', status: 'pending' }]
    expect(await call(steps)).toMatchObject({ ok: true })
    expect(await call([steps[0], steps[0]])).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' })
    expect(await call(steps.map(step => ({ ...step, status: 'in_progress' })))).toMatchObject({ ok: false })
    expect(plan.snapshot()).toEqual(steps)
    expect(await call(steps.map(step => ({ ...step, status: 'completed' })))).toMatchObject({ ok: true })
    expect(await executor.execute({ id: 'g', name: 'get_plan', arguments: '{}' })).toMatchObject({ ok: true, value: { steps: [{ status: 'completed' }, { status: 'completed' }] } })
    plan.reset()
    expect(plan.snapshot()).toEqual([])
  })
})

describe('只读子 Agent', () => {
  it('隔离会话、过滤副作用和递归工具、限制委派次数，并回填结论', async () => {
    const requests: ModelRequest[] = []
    const spy = vi.fn(() => ({ changed: true }))
    const registry = createBuiltinRegistry().register(defineTool({
      name: 'write_file', description: '写入', schema: z.strictObject({}), execute: spy,
    }))
    const provider: ModelProvider = {
      generate(request) { return collectResponse(this.stream(request)) },
      async *stream(request) {
        requests.push(request)
        const last = request.messages.at(-1)
        if (last?.role === 'user') {
          yield { type: 'tool-call', call: { id: 'child', name: 'write_file', arguments: '{}' } }
          yield { type: 'finish', reason: 'tool_calls' }
        } else {
          expect(last?.content).toContain('UNKNOWN_TOOL')
          yield { type: 'text-delta', text: '只读结论' }
          yield { type: 'finish', reason: 'stop' }
        }
      },
    }
    const runner = new SubagentRunner(provider, registry)
    runner.register(registry)
    const executor = new ToolExecutor(registry)
    const task = { id: 'delegate', name: 'delegate_task', arguments: '{"role":"review","task":"检查子任务"}' }
    expect(await executor.execute(task)).toMatchObject({ ok: true, value: { summary: '只读结论' } })
    expect(requests[0]?.tools?.map(tool => tool.name)).toEqual(['calculator', 'current_time'])
    expect(requests[0]?.messages.at(-1)).toEqual({ role: 'user', content: '检查子任务' })
    expect(spy).not.toHaveBeenCalled()
    expect(await executor.execute(task)).toMatchObject({ ok: true })
    expect(await executor.execute(task)).toMatchObject({ ok: false, message: '本轮子 Agent 次数已达上限（2）' })
    runner.resetTurn()
    expect(await executor.execute(task)).toMatchObject({ ok: true })
  })

  it('子 Agent 继承父会话的拒绝规则', async () => {
    const requests: ModelRequest[] = []
    const registry = createBuiltinRegistry()
    const provider: ModelProvider = {
      generate(request) { return collectResponse(this.stream(request)) },
      async *stream(request) {
        requests.push(request)
        if (request.messages.at(-1)?.role === 'user') {
          yield { type: 'tool-call', call: { id: 'calc', name: 'calculator', arguments: '{"operation":"add","a":1,"b":2}' } }
          yield { type: 'finish', reason: 'tool_calls' }
        } else {
          expect(request.messages.at(-1)?.content).toContain('PERMISSION_DENIED')
          yield { type: 'text-delta', text: '策略拒绝' }
          yield { type: 'finish', reason: 'stop' }
        }
      },
    }
    const policy = new PermissionPolicy({ default: 'allow', allow: [], ask: [], deny: ['calculator'] })
    new SubagentRunner(provider, registry, policy.hooks()).register(registry)
    expect(await new ToolExecutor(registry).execute({ id: 'c', name: 'delegate_task', arguments: '{"role":"explore","task":"计算"}' })).toMatchObject({ ok: true, value: { summary: '策略拒绝' } })
    expect(requests).toHaveLength(2)
  })
})

describe('细粒度权限策略', () => {
  it('deny > ask > allow > default，命令匹配采用精确程序名称', () => {
    const policy = new PermissionPolicy({ default: 'deny', allow: ['read_*', 'run_command:git', 'mcp_*'], ask: ['read_file'], deny: ['mcp_demo_*', 'run_command:rm'] })
    expect(policy.decide('read_file', {})).toBe('ask')
    expect(policy.decide('read_other', {})).toBe('allow')
    expect(policy.decide('mcp_demo_echo', {})).toBe('deny')
    expect(policy.decide('run_command', { command: 'git' })).toBe('allow')
    expect(policy.decide('run_command', { command: '/usr/bin/git' })).toBe('deny')
    expect(policy.decide('run_command', { command: 'rm' })).toBe('deny')
    expect(policy.decide('unknown', {})).toBe('deny')
  })

  it('ask 默认拒绝，批准后允许只读操作；后续 Hook 不可覆盖拒绝', async () => {
    const registry = createBuiltinRegistry()
    const call = { id: 'c', name: 'calculator', arguments: '{"operation":"add","a":1,"b":2}' }
    const policy = new PermissionPolicy({ default: 'allow', allow: [], ask: ['calculator'], deny: [] })
    expect(await new ToolExecutor(registry, policy.hooks()).execute(call)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' })
    const approve = vi.fn(() => true)
    expect(await new ToolExecutor(registry, policy.hooks(approve)).execute(call)).toMatchObject({ ok: true, value: { result: 3 } })
    expect(approve).toHaveBeenCalledTimes(1)
    const deny = vi.fn(() => false), allow = vi.fn(() => true)
    expect(await new ToolExecutor(registry, combineToolHooks({ beforeToolCall: deny }, { beforeToolCall: allow })).execute(call)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' })
    expect(allow).not.toHaveBeenCalled()
  })

  it('允许规则不能绕过文件写入审批，并严格校验配置', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mini-agent-policy-'))
    try {
      const file = join(directory, 'policy.json')
      await writeFile(file, '{ "default": "deny", "allow": ["write_file"] }')
      const policy = new PermissionPolicy(await readPolicy(file))
      const registry = createCodingRegistry(await Workspace.create(directory))
      expect(await new ToolExecutor(registry, policy.hooks()).execute({ id: 'c', name: 'write_file', arguments: '{"path":"new.txt","content":"no"}' })).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' })
      await expect(readFile(join(directory, 'new.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
      await writeFile(file, '{"allow":["read*file"]}')
      await expect(readPolicy(file)).rejects.toThrow('配置格式无效')
    } finally { await rm(directory, { recursive: true, force: true }) }
  })
})
