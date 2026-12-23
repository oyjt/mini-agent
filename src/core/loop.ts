import { contextSize, validateContextBudget } from '../advanced/context.ts'
import type { ToolHooks } from '../extensions/hooks.ts'
import type { Message, ModelEvent, ModelProvider, ToolCall } from '../models/provider.ts'
import { ToolExecutor, type ToolResult } from '../tools/executor.ts'
import { ToolRegistry } from '../tools/registry.ts'

export type AgentEvent = ModelEvent
  | { type: 'context-compacted'; removedMessages: number; beforeChars: number; afterChars: number }
  | { type: 'tool-start'; name: string; id: string; step: number; arguments?: string }
  | { type: 'tool-result'; name: string; id: string; result: ToolResult }

export interface LoopOptions {
  registry?: ToolRegistry
  maxSteps?: number
  maxToolCalls?: number
  hooks?: ToolHooks
  maxContextChars?: number
}

/** 每一步调用模型；收到工具调用时顺序执行并回填，再次调用模型。 */
export class AgentLoop {
  private readonly provider: ModelProvider
  private readonly registry: ToolRegistry
  private readonly executor: ToolExecutor
  private readonly maxSteps: number
  private readonly maxToolCalls: number
  private readonly maxContextChars?: number

  constructor(provider: ModelProvider, options: LoopOptions = {}) {
    this.provider = provider
    this.registry = options.registry ?? new ToolRegistry()
    this.executor = new ToolExecutor(this.registry, options.hooks)
    this.maxSteps = options.maxSteps ?? 8
    this.maxToolCalls = options.maxToolCalls ?? 16
    this.maxContextChars = options.maxContextChars
    if (this.maxContextChars !== undefined) validateContextBudget(this.maxContextChars)
    if (![this.maxSteps, this.maxToolCalls].every(n => Number.isSafeInteger(n) && n > 0 && n <= 100)) {
      throw new Error('步骤或工具调用次数限制无效（1–100）')
    }
  }

  async *run(messages: readonly Message[], signal?: AbortSignal): AsyncGenerator<AgentEvent, Message[]> {
    const added: Message[] = []
    const usedIds = new Set<string>()
    let totalCalls = 0
    const definitions = this.registry.getDefinitions()

    for (let step = 1; step <= this.maxSteps; step++) {
      signal?.throwIfAborted()
      const requestMessages = [...messages, ...added]
      if (this.maxContextChars !== undefined && contextSize(requestMessages) > this.maxContextChars) throw new Error('本轮工具结果超过上下文预算，请缩小任务或提高预算')
      let text = ''
      const calls: ToolCall[] = []
      let finish: string | undefined
      for await (const event of this.provider.stream({ messages: requestMessages, ...(definitions.length ? { tools: definitions } : {}), signal })) {
        signal?.throwIfAborted()
        if (finish !== undefined) throw new Error('模型在结束事件后继续输出')
        switch (event.type) {
          case 'text-delta':
            text += event.text
            if (this.maxContextChars !== undefined && text.length > this.maxContextChars) throw new Error('模型输出超过上下文预算')
            yield event; break
          case 'usage': yield event; break
          case 'tool-call':
            calls.push(event.call)
            if (calls.length > this.maxToolCalls - totalCalls) throw new Error('工具调用次数超过限制')
            break
          case 'finish': finish = event.reason; break
        }
      }
      signal?.throwIfAborted()
      if (!finish) throw new Error('模型流未正常结束')
      if ((finish === 'tool_calls') !== Boolean(calls.length)) throw new Error('工具调用与结束原因不一致')
      if (!calls.length) {
        added.push({ role: 'assistant', content: text })
        yield { type: 'finish', reason: finish }
        return added
      }
      if (step === this.maxSteps) throw new Error('Agent 已达到最大步骤数')
      // 先检查整批 ID，避免执行到一半才发现无法回填。
      for (const call of calls) {
        if (!call.id || !call.name || usedIds.has(call.id)) throw new Error('工具调用 ID 缺失或重复')
        usedIds.add(call.id)
      }
      if (!definitions.length) throw new Error('当前模式未启用工具')
      totalCalls += calls.length
      added.push({ role: 'assistant', content: text, toolCalls: calls })
      for (const call of calls) {
        signal?.throwIfAborted()
        yield { type: 'tool-start', id: call.id, name: call.name, step, arguments: call.arguments }
        const result = await this.executor.execute(call, { signal })
        added.push({ role: 'tool', toolCallId: call.id, content: JSON.stringify(result) })
        yield { type: 'tool-result', id: call.id, name: call.name, result }
      }
    }
    throw new Error('Agent 已达到最大步骤数')
  }
}
