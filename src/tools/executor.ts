import type { ToolHooks } from '../extensions/hooks.ts'
import { ToolError } from './errors.ts'
import type { ToolCall } from '../models/provider.ts'
import type { ToolContext, ToolRegistry } from './registry.ts'

export type ToolResult =
  | { ok: true; value: unknown }
  | { ok: false; code: 'UNKNOWN_TOOL' | 'INVALID_JSON' | 'INVALID_ARGUMENTS' | 'EXECUTION_FAILED' | 'RESULT_TOO_LARGE' | 'PERMISSION_DENIED'; message: string }

function failure(code: Extract<ToolResult, { ok: false }>['code'], message: string): ToolResult {
  return { ok: false, code, message }
}

/** 工具执行的唯一入口：白名单 → JSON 解析 → Schema 校验 → 执行 → 结果。 */
export class ToolExecutor {
  private readonly registry: ToolRegistry
  private readonly hooks?: ToolHooks

  constructor(registry: ToolRegistry, hooks?: ToolHooks) {
    this.registry = registry
    this.hooks = hooks
  }

  private hookError(phase: 'before' | 'after'): void {
    try { this.hooks?.onHookError?.(phase) } catch { /* 日志异常不能改变工具结果 */ }
  }

  async execute(call: ToolCall, context: ToolContext = {}): Promise<ToolResult> {
    context.signal?.throwIfAborted()
    const tool = this.registry.get(call.name)
    if (!tool) return failure('UNKNOWN_TOOL', '工具未注册')
    if (call.arguments.length > 16384) return failure('INVALID_ARGUMENTS', '工具参数超过长度限制')
    let input: unknown
    try { input = JSON.parse(call.arguments) }
    catch { return failure('INVALID_JSON', '工具参数不是有效 JSON') }
    let validated: ReturnType<typeof tool.validate>
    try { validated = tool.validate(input) }
    catch { return failure('INVALID_ARGUMENTS', '无法校验工具参数') }
    if (!validated.success) return failure('INVALID_ARGUMENTS', '工具参数不符合 Schema')
    const event = { name: call.name, id: call.id, input: validated.data }
    const started = performance.now()
    let result: ToolResult
    let allowed = true
    try { allowed = await this.hooks?.beforeToolCall?.(structuredClone(event), context.signal) !== false }
    catch { this.hookError('before'); allowed = false }
    context.signal?.throwIfAborted()
    if (!allowed) result = failure('PERMISSION_DENIED', 'Hook 拒绝了本次工具调用')
    else {
      try {
        const value = await tool.execute(validated.data, context)
        context.signal?.throwIfAborted()
        const serialized = JSON.stringify(value)
        if (serialized === undefined) result = failure('EXECUTION_FAILED', '工具未返回可序列化结果')
        else if (serialized.length > 16384) result = failure('RESULT_TOO_LARGE', '工具结果超过长度限制')
        else result = { ok: true, value: JSON.parse(serialized) as unknown }
      } catch (error) {
        context.signal?.throwIfAborted()
        result = error instanceof ToolError ? failure(error.code, error.message) : failure('EXECUTION_FAILED', '工具执行失败')
      }
    }
    try {
      await this.hooks?.afterToolCall?.(structuredClone({ ...event, result, durationMs: performance.now() - started }))
    } catch { this.hookError('after') }
    context.signal?.throwIfAborted()
    return result
  }
}
