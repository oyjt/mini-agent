import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ChatSession } from '../src/core/session.ts'
import { OpenAIProvider } from '../src/models/openai.ts'
import { collectResponse, type ModelEvent, type ModelProvider, type ModelRequest, type ToolCall } from '../src/models/provider.ts'
import { createBuiltinRegistry } from '../src/tools/builtin.ts'
import { ToolExecutor } from '../src/tools/executor.ts'
import { defineTool, ToolRegistry } from '../src/tools/registry.ts'

const call = (id = 'c1', args = '{"operation":"multiply","a":27,"b":34}', name = 'calculator'): ToolCall =>
  ({ id, name, arguments: args })

function mock(stream: (request: ModelRequest) => AsyncIterable<ModelEvent>): ModelProvider {
  return { stream, generate: request => collectResponse(stream(request)) }
}
async function drain<T>(events: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = []
  for await (const event of events) result.push(event)
  return result
}

describe('工具系统', () => {
  it('同一 Schema 用于模型定义与运行时校验', async () => {
    const registry = createBuiltinRegistry()
    const schema = registry.getDefinitions().find(t => t.name === 'calculator')?.inputSchema
    expect(schema?.type).toBe('object')
    expect(schema?.required).toEqual(['operation', 'a', 'b'])
    const executor = new ToolExecutor(registry)
    expect(await executor.execute(call())).toEqual({ ok: true, value: { result: 918 } })
    expect(await executor.execute(call('a', '{}'))).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' })
    expect(await executor.execute(call('b', '{'))).toMatchObject({ ok: false, code: 'INVALID_JSON' })
    expect(await executor.execute(call('c', '{}', 'shell'))).toMatchObject({ ok: false, code: 'UNKNOWN_TOOL' })
    expect(await executor.execute(call('d', '{"operation":"divide","a":4,"b":0}'))).toMatchObject({ ok: false, code: 'EXECUTION_FAILED' })
    expect(await executor.execute(call('e', '{"operation":"add","a":1,"b":2,"extra":true}'))).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' })
  })
  it('阻止无效参数和已取消的请求进入执行函数', async () => {
    const execute = vi.fn(() => ({ result: 1 }))
    const tool = defineTool({ name: 'test', description: '测试', schema: z.strictObject({ value: z.number() }), execute })
    const registry = new ToolRegistry().register(tool)
    expect(() => registry.register(tool)).toThrow('已注册')
    const executor = new ToolExecutor(registry)
    await executor.execute(call('x', '{"value":"bad"}', 'test'))
    const abort = new AbortController()
    abort.abort()
    await expect(executor.execute(call('y', '{"value":2}', 'test'), { signal: abort.signal })).rejects.toThrow()
    expect(execute).not.toHaveBeenCalled()
  })
  it('限制工具返回结果大小', async () => {
    const registry = new ToolRegistry().register(defineTool({
      name: 'large', description: '测试', schema: z.strictObject({}), execute: () => 'x'.repeat(17000),
    }))
    expect(await new ToolExecutor(registry).execute(call('x', '{}', 'large'))).toMatchObject({ code: 'RESULT_TOO_LARGE' })
  })
})

describe('Agent Loop', () => {
  it('回填多工具调用结果，保留完整消息链并继续多轮会话', async () => {
    const requests: ModelRequest[] = []
    const session = new ChatSession(mock(async function* (request) {
      requests.push(request)
      if (requests.length === 1) {
        yield { type: 'tool-call', call: call() }
        yield { type: 'tool-call', call: call('c2', '{}', 'current_time') }
        yield { type: 'finish', reason: 'tool_calls' }
      } else {
        yield { type: 'text-delta', text: '计算结果为 918' }
        yield { type: 'finish', reason: 'stop' }
      }
    }), '系统', { registry: createBuiltinRegistry() })
    const events = await drain(session.send('计算'))
    expect(events.map(event => event.type)).toEqual(['tool-start', 'tool-result', 'tool-start', 'tool-result', 'text-delta', 'finish'])
    expect(requests[0]?.tools?.map(t => t.name)).toEqual(['calculator', 'current_time'])
    expect(requests[1]?.messages.map(message => message.role)).toEqual(['system', 'user', 'assistant', 'tool', 'tool'])
    expect(requests[1]?.messages[3]).toEqual({ role: 'tool', toolCallId: 'c1', content: '{"ok":true,"value":{"result":918}}' })
    expect(requests[1]?.messages[4]).toMatchObject({ role: 'tool', toolCallId: 'c2' })
    await drain(session.send('再解释一下'))
    expect(requests[2]?.messages).toHaveLength(7)
  })
  it('工具失败时给模型结构化反馈，可以修正后完成', async () => {
    let rounds = 0
    const session = new ChatSession(mock(async function* (request) {
      rounds++
      if (rounds <= 2) {
        if (rounds === 2) expect(request.messages.at(-1)?.content).toContain('INVALID_JSON')
        yield { type: 'tool-call', call: rounds === 1 ? call('bad', '{') : call('good') }
        yield { type: 'finish', reason: 'tool_calls' }
      } else {
        expect(request.messages.at(-1)?.content).toContain('918')
        yield { type: 'text-delta', text: '918' }
        yield { type: 'finish', reason: 'stop' }
      }
    }), '系统', { registry: createBuiltinRegistry() })
    await drain(session.send('计算'))
    expect(rounds).toBe(3)
    expect(session.history.at(-1)?.content).toBe('918')
  })
  it('达到步数上限时不再执行工具，失败轮次不提交历史', async () => {
    const execute = vi.fn(() => 'ok')
    const registry = new ToolRegistry().register(defineTool({ name: 'test', description: '测试', schema: z.strictObject({}), execute }))
    const session = new ChatSession(mock(async function* () {
      yield { type: 'tool-call', call: call('x', '{}', 'test') }
      yield { type: 'finish', reason: 'tool_calls' }
    }), '系统', { registry, maxSteps: 1 })
    await expect(drain(session.send('执行'))).rejects.toThrow('最大步骤数')
    expect(execute).not.toHaveBeenCalled()
    expect(session.history).toHaveLength(1)
  })
  it('批量工具次数超限、重复 ID 都在执行前终止', async () => {
    const execute = vi.fn(() => 'ok')
    const registry = new ToolRegistry().register(defineTool({ name: 'test', description: '测试', schema: z.strictObject({}), execute }))
    const model = mock(async function* () {
      yield { type: 'tool-call', call: call('same', '{}', 'test') }
      yield { type: 'tool-call', call: call('same', '{}', 'test') }
      yield { type: 'finish', reason: 'tool_calls' }
    })
    for (const maxToolCalls of [1, 2]) {
      const session = new ChatSession(model, '系统', { registry, maxToolCalls })
      await expect(drain(session.send('执行'))).rejects.toThrow()
      expect(session.history).toHaveLength(1)
    }
    expect(execute).not.toHaveBeenCalled()
  })
  it('工具开始事件之后取消，不执行且不写历史', async () => {
    const execute = vi.fn(() => 'ok')
    const registry = new ToolRegistry().register(defineTool({ name: 'test', description: '测试', schema: z.strictObject({}), execute }))
    const session = new ChatSession(mock(async function* () {
      yield { type: 'tool-call', call: call('x', '{}', 'test') }
      yield { type: 'finish', reason: 'tool_calls' }
    }), '系统', { registry })
    const abort = new AbortController()
    const stream = session.send('执行', abort.signal)
    expect((await stream.next()).value).toMatchObject({ type: 'tool-start' })
    abort.abort()
    await expect(stream.next()).rejects.toThrow()
    expect(execute).not.toHaveBeenCalled()
    expect(session.history).toHaveLength(1)
  })
})

describe('流式 Function Calling', () => {
  it('按 index 拼接多个工具的参数并映射后续 wire 消息', async () => {
    const bodies: Record<string, unknown>[] = []
    const frames = (items: unknown[]) => new Response(items.map(item => 'data: ' + (item === '[DONE]' ? item : JSON.stringify(item)) + '\n\n').join(''), {
      headers: { 'content-type': 'text/event-stream' },
    })
    const provider = new OpenAIProvider({
      apiKey: 'test', model: 'mock',
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)))
        if (bodies.length === 1) return frames([
          { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'calculator', arguments: '{"operation":"multiply",' } }, { index: 1, id: 'c2', function: { name: 'current_time', arguments: '{' } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 1, function: { arguments: '}' } }, { index: 0, function: { arguments: '"a":27,"b":34}' } }] } }] },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }, '[DONE]',
        ])
        return frames([{ choices: [{ delta: { content: '918' }, finish_reason: 'stop' }] }, '[DONE]'])
      },
    })
    const session = new ChatSession(provider, '系统', { registry: createBuiltinRegistry() })
    await drain(session.send('计算'))
    expect(bodies[0]?.tools).toMatchObject([{ type: 'function', function: { name: 'calculator' } }, { type: 'function', function: { name: 'current_time' } }])
    expect(bodies[1]?.messages).toMatchObject([
      { role: 'system', content: '系统' },
      { role: 'user', content: '计算' },
      { role: 'assistant', content: null, tool_calls: [
        { id: 'c1', type: 'function', function: { name: 'calculator', arguments: '{"operation":"multiply","a":27,"b":34}' } },
        { id: 'c2', type: 'function', function: { name: 'current_time', arguments: '{}' } },
      ] },
      { role: 'tool', tool_call_id: 'c1', content: '{"ok":true,"value":{"result":918}}' },
      { role: 'tool', tool_call_id: 'c2' },
    ])
  })
})
