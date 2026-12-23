import { ToolError } from '../errors.ts'

/** 审批内容独立于模型提示词，默认拒绝；每次审批只对应一次具体操作。 */
export type PermissionRequest =
  | { kind: 'write'; path: string; content: string }
  | { kind: 'edit'; path: string; before: string; after: string }
  | { kind: 'command'; cwd: string; command: string; args: string[]; timeoutMs: number }

export type Approve = (request: PermissionRequest, signal?: AbortSignal) => boolean | Promise<boolean>

export async function requireApproval(approve: Approve | undefined, request: PermissionRequest, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  const allowed = await approve?.(structuredClone(request), signal)
  signal?.throwIfAborted()
  if (allowed !== true) throw new ToolError('PERMISSION_DENIED', '用户未授权本次操作')
}
