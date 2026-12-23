import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChatSession } from '../core/session.ts'
import { collectResponse, type ModelProvider, type ModelRequest } from '../models/provider.ts'
import { createBuiltinRegistry } from '../tools/builtin.ts'
import { ToolExecutor } from '../tools/executor.ts'
import { PermissionPolicy } from '../advanced/policy.ts'
import { PlanStore } from '../advanced/plan.ts'
import { ContextCompactor } from '../advanced/context.ts'
import { SessionStore } from './store.ts'

interface Evaluation { name: string; run(): Promise<void> }

function calculatorProvider(): ModelProvider {
  return {
    generate(request) { return collectResponse(this.stream(request)) },
    async *stream(request: ModelRequest) {
      if (request.messages.at(-1)?.role === 'user') {
        yield { type: 'tool-call', call: { id: 'eval-calc', name: 'calculator', arguments: '{"operation":"multiply","a":27,"b":34}' } }
        yield { type: 'finish', reason: 'tool_calls' }
      } else {
        const result = JSON.parse(request.messages.at(-1)!.content)
        assert.equal(result.value.result, 918)
        yield { type: 'text-delta', text: String(result.value.result) }
        yield { type: 'finish', reason: 'stop' }
      }
    },
  }
}

const cases: Evaluation[] = [
  { name: '工具调用与结果回填', async run() {
    const session = new ChatSession(calculatorProvider(), '测试', { registry: createBuiltinRegistry() })
    for await (const _ of session.send('计算 27 × 34')) { /* 消费流 */ }
    assert.equal(session.history.at(-1)?.content, '918')
    assert.equal(session.history.filter(message => message.role === 'tool').length, 1)
  } },
  { name: '权限拒绝优先', async run() {
    const policy = new PermissionPolicy({ default: 'allow', allow: ['calculator'], ask: [], deny: ['calculator'] })
    const executor = new ToolExecutor(createBuiltinRegistry(), policy.hooks())
    const result = await executor.execute({ id: 'deny', name: 'calculator', arguments: '{"operation":"add","a":1,"b":2}' })
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.code, 'PERMISSION_DENIED')
  } },
  { name: '计划状态校验', async run() {
    const registry = createBuiltinRegistry(), plan = new PlanStore()
    plan.register(registry)
    const executor = new ToolExecutor(registry)
    const steps = [{ id: 'a', title: '验证', status: 'completed' }]
    assert.equal((await executor.execute({ id: 'plan', name: 'update_plan', arguments: JSON.stringify({ steps }) })).ok, true)
    assert.deepEqual(plan.snapshot(), steps)
  } },
  { name: '上下文压缩预算', async run() {
    const provider: ModelProvider = {
      async *stream() {},
      async generate() { return { message: { role: 'assistant', content: '已完成旧任务' }, finishReason: 'stop' } },
    }
    const result = await new ContextCompactor(provider, 4000).compact([
      { role: 'system', content: '规则' }, { role: 'user', content: 'x'.repeat(3500) }, { role: 'assistant', content: '旧结果' },
    ], { role: 'user', content: '后续任务' })
    assert.ok(result.afterChars < result.beforeChars)
    assert.equal(result.history[0]?.content, '规则')
  } },
  { name: '会话持久化与恢复', async run() {
    const root = await mkdtemp(join(tmpdir(), 'mini-agent-eval-'))
    const provider = calculatorProvider()
    try {
      const session = new ChatSession(provider, '测试')
      const store = await SessionStore.open(root, 'eval', 'scope')
      try { await store.save({ history: session.history }) } finally { await store.close() }
      const restored = await SessionStore.open(root, 'eval', 'scope')
      try {
        const data = await restored.load()
        assert.ok(data)
        const next = new ChatSession(provider, '测试')
        next.restore(data.history)
        assert.deepEqual(next.history, session.history)
      } finally { await restored.close() }
    } finally { await rm(root, { recursive: true, force: true }) }
  } },
]

export async function evaluate() {
  const results = []
  for (const item of cases) {
    const start = performance.now()
    try { await item.run(); results.push({ name: item.name, passed: true, durationMs: Math.round(performance.now() - start) }) }
    catch (error) { results.push({ name: item.name, passed: false, durationMs: Math.round(performance.now() - start), error: error instanceof Error ? error.message : '未知错误' }) }
  }
  return { passed: results.filter(result => result.passed).length, total: results.length, results }
}

if (import.meta.main) {
  const report = await evaluate()
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2))
  else {
    for (const result of report.results) console.log((result.passed ? '✓' : '✗') + ' ' + result.name + ' (' + result.durationMs + 'ms)' + ('error' in result ? '：' + result.error : ''))
    console.log('评估结果：' + report.passed + '/' + report.total)
  }
  if (report.passed !== report.total) process.exitCode = 1
}
