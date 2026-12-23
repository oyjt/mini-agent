import type { ToolResult } from '../tools/executor.ts'

export interface ToolHookInfo {
  name: string
  id: string
  input: unknown
}

export interface ToolHooks {
  /** 可以拒绝，但不能修改真实参数或替代工具本身的权限检查。 */
  beforeToolCall?(event: ToolHookInfo, signal?: AbortSignal): boolean | void | Promise<boolean | void>
  /** 观察结果，不参与结果回填；异常不会导致已完成的副作用被误报失败。 */
  afterToolCall?(event: ToolHookInfo & { result: ToolResult; durationMs: number }): void | Promise<void>
  onHookError?(phase: 'before' | 'after'): void
}

/** 示例 Hook：仅记录工具名、耗时和状态，不记录参数与结果内容。 */
export function createTraceHooks(write: (line: string) => void): ToolHooks {
  return {
    beforeToolCall({ name }) { write('[Hook] 开始：' + name) },
    afterToolCall({ name, result, durationMs }) {
      write('[Hook] 完成：' + name + '，' + Math.round(durationMs) + 'ms，' + (result.ok ? '成功' : result.code))
    },
    onHookError(phase) { write('[Hook] ' + phase + ' 回调失败') },
  }
}

/** 组合策略与观测 Hook；任意前置拒绝都不可被后面的 Hook 放行。 */
export function combineToolHooks(...hooks: Array<ToolHooks | undefined>): ToolHooks {
  const active = hooks.filter((hook): hook is ToolHooks => hook !== undefined)
  return {
    async beforeToolCall(event, signal) {
      for (const hook of active) {
        signal?.throwIfAborted()
        if (await hook.beforeToolCall?.(structuredClone(event), signal) === false) return false
      }
    },
    async afterToolCall(event) {
      for (const hook of active) {
        try { await hook.afterToolCall?.(structuredClone(event)) }
        catch { try { hook.onHookError?.('after') } catch { /* 观察器异常不影响执行结果 */ } }
      }
    },
    onHookError(phase) {
      for (const hook of active) {
        try { hook.onHookError?.(phase) } catch { /* 不能由错误处理器改变工具结果 */ }
      }
    },
  }
}
