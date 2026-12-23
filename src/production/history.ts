import { z } from 'zod'
import type { Message } from '../models/provider.ts'

const call = z.strictObject({ id: z.string().min(1).max(500), name: z.string().min(1).max(64), arguments: z.string().max(16384) })
const text = z.string().max(1000000)
const schema = z.array(z.discriminatedUnion('role', [
  z.strictObject({ role: z.literal('system'), content: text }),
  z.strictObject({ role: z.literal('user'), content: text }),
  z.strictObject({ role: z.literal('assistant'), content: text, toolCalls: z.array(call).min(1).max(100).optional() }),
  z.strictObject({ role: z.literal('tool'), content: text, toolCallId: z.string().min(1).max(500) }),
])).max(2000)

/** 恢复前校验消息形状及完整的工具调用链；从不执行历史调用。 */
export function validateHistory(value: unknown): Message[] {
  const result = schema.safeParse(value)
  if (!result.success) throw new Error('会话历史格式无效')
  const history: Message[] = result.data
  let pending: string[] = []
  let hasUser = false
  let afterTools = false
  const ids = new Set<string>()
  for (let i = 0; i < history.length; i++) {
    const message = history[i]!
    if (pending.length) {
      if (message.role !== 'tool' || message.toolCallId !== pending.shift()) throw new Error('会话工具调用链不完整')
      if (!pending.length) afterTools = true
      continue
    }
    if (message.role === 'tool' || (message.role === 'system' && i !== 0)) throw new Error('会话消息顺序无效')
    if (afterTools && message.role !== 'assistant') throw new Error('工具结果后缺少模型回应')
    afterTools = false
    if (message.role === 'user') { hasUser = true; ids.clear() }
    if (message.role === 'assistant') {
      if (!hasUser) throw new Error('会话缺少用户消息')
      if (message.toolCalls?.length) {
        pending = message.toolCalls.map(item => item.id)
        for (const id of pending) {
          if (ids.has(id)) throw new Error('会话工具 ID 重复')
          ids.add(id)
        }
      } else hasUser = false
    }
  }
  const last = history.at(-1)
  if (pending.length || (last && last.role !== 'system' && (last.role !== 'assistant' || last.toolCalls?.length))) throw new Error('仅能恢复已完成的会话轮次')
  return history
}
