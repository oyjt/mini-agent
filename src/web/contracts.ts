/** Web 展示协议；不包含模型密钥、原始工具参数或结果。 */
import type { PlanStep } from '../advanced/plan.ts'
export interface ToolTrace {
  id: string
  name: string
  step: number
  detail?: string
  status: 'running' | 'success' | 'error'
  durationMs?: number
  code?: string
}
export interface WebTurn {
  id: string
  user: string
  assistant: string
  createdAt: string
  tools: ToolTrace[]
  durationMs?: number
  tokens?: number
  compacted?: number
}
export interface WebSessionInfo { id: string; title: string; savedAt: string }
export interface WebState {
  model: string
  mode: string
  workspace?: string
  sessionId?: string
  sessions: WebSessionInfo[]
  turns: WebTurn[]
  plan: PlanStep[]
  busy: boolean
  persistent: boolean
}
export type WebEvent =
  | { type: 'text-delta'; text: string }
  | { type: 'tool-start'; tool: ToolTrace }
  | { type: 'tool-result'; tool: ToolTrace }
  | { type: 'plan'; plan: PlanStep[] }
  | { type: 'context-compacted'; removedMessages: number }
  | { type: 'usage'; usage: { inputTokens: number; outputTokens: number; totalTokens: number } }
  | { type: 'done'; turn: WebTurn; plan: PlanStep[] }
  | { type: 'error'; message: string }
