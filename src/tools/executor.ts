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

  constructor(registry: ToolRegistry) { this.registry = registry }

  async execute(call: ToolCall, context: ToolContext = {}): Promise<ToolResult> {
    context.signal?.throwIfAborted()
    const tool = this.registry.get(call.name)
    if (!tool) return failure('UNKNOWN_TOOL', '工具未注册')
    if (call.arguments.length > 16384) return failure('INVALID_ARGUMENTS', '工具参数超过长度限制')
    let input: unknown
    try { input = JSON.parse(call.arguments) }
    catch { return failure('INVALID_JSON', '工具参数不是有效 JSON') }
    const validated = tool.validate(input)
    if (!validated.success) return failure('INVALID_ARGUMENTS', '工具参数不符合 Schema')
    try {
      const value = await tool.execute(validated.data, context)
      context.signal?.throwIfAborted()
      const serialized = JSON.stringify(value)
      if (serialized === undefined) return failure('EXECUTION_FAILED', '工具未返回可序列化结果')
      if (serialized.length > 16384) return failure('RESULT_TOO_LARGE', '工具结果超过长度限制')
      return { ok: true, value: JSON.parse(serialized) as unknown }
    } catch (error) {
      context.signal?.throwIfAborted()
      if (error instanceof ToolError) return failure(error.code, error.message)
      return failure('EXECUTION_FAILED', '工具执行失败')
    }
  }
}
