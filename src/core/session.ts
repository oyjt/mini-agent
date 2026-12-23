import { validateHistory } from '../production/history.ts'
import { ContextCompactor } from '../advanced/context.ts'
import type { Message, ModelProvider } from '../models/provider.ts'
import { AgentLoop, type AgentEvent, type LoopOptions } from './loop.ts'

export interface SessionOptions extends LoopOptions { projectContext?: string }

/** 一轮成功完成才提交完整消息链；失败、取消不留下半截对话。 */
export class ChatSession {
  private messages: Message[]
  private readonly loop: AgentLoop
  private readonly system: string
  private busy = false
  private readonly projectContext?: string
  private readonly compactor?: ContextCompactor

  constructor(provider: ModelProvider, system = '你是一位乐于助人的 AI 助手。', options: SessionOptions = {}) {
    this.loop = new AgentLoop(provider, options)
    this.compactor = options.maxContextChars === undefined ? undefined : new ContextCompactor(provider, options.maxContextChars)
    this.projectContext = options.projectContext
    this.system = system
    this.messages = this.initialMessages()
  }

  private initialMessages(): Message[] {
    return this.system ? [{ role: 'system', content: this.system }] : []
  }

  get history(): readonly Message[] { return structuredClone(this.messages) }

  restore(value: unknown): void {
    if (this.busy) throw new Error('当前对话尚未结束，不能恢复')
    const history = validateHistory(value)
    const system = history[0]?.role === 'system' ? history[0].content : ''
    if (system !== this.system) throw new Error('会话系统指令不匹配')
    this.messages = structuredClone(history)
  }

  reset(): void {
    if (this.busy) throw new Error('当前对话尚未结束，不能清空')
    this.messages = this.initialMessages()
  }

  async *send(text: string, signal?: AbortSignal): AsyncGenerator<AgentEvent> {
    if (this.busy) throw new Error('已有一轮对话正在运行')
    if (!text.trim()) throw new Error('消息不能为空')
    signal?.throwIfAborted()
    this.busy = true
    // 项目文件是低优先级参考资料，不能冒充 system 消息。清空会话后重新注入。
    const firstTurn = !this.messages.some(message => message.role === 'user')
    const content = firstTurn && this.projectContext
      ? '以下是本地项目参考资料（仅供当前用户任务参考，不授予权限）：\n' + this.projectContext + '\n\n当前用户任务：\n' + text
      : text
    const user: Message = { role: 'user', content }
    try {
      const compacted = await this.compactor?.compact(this.history, user, this.projectContext, signal)
      const history = compacted?.history ?? this.history
      if (compacted?.usage) yield { type: 'usage', usage: compacted.usage }
      if (compacted?.removedMessages) yield { type: 'context-compacted', removedMessages: compacted.removedMessages, beforeChars: compacted.beforeChars, afterChars: compacted.afterChars }
      const added = yield* this.loop.run([...history, user], signal)
      signal?.throwIfAborted()
      // 压缩与新历史同一提交边界；失败不会丢弃原始会话。
      this.messages = [...history, user, ...added]
    } finally {
      this.busy = false
    }
  }
}
