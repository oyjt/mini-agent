import { lstat, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { z } from 'zod'
import type { ToolHooks } from '../extensions/hooks.ts'
import { requireApproval, type Approve } from '../tools/coding/permission.ts'

const pattern = z.string().min(1).max(240).refine(value =>
  /^(?:[a-zA-Z0-9_-]+\*?|\*)$/.test(value) || /^run_command:[^\x00-\x1f*]+$/.test(value))
const policySchema = z.strictObject({
  default: z.enum(['allow', 'deny']).default('allow'),
  allow: z.array(pattern).max(100).default([]),
  ask: z.array(pattern).max(100).default([]),
  deny: z.array(pattern).max(100).default([]),
})
export type PolicyConfig = z.output<typeof policySchema>
export type Decision = 'allow' | 'ask' | 'deny'

export async function readPolicy(path: string): Promise<PolicyConfig> {
  const file = resolve(path)
  const info = await lstat(file).catch(() => { throw new Error('无法读取权限配置') })
  if (!info.isFile() || info.size > 32768) throw new Error('权限配置必须是小于 32 KiB 的普通 JSON 文件')
  let raw: unknown
  try { raw = JSON.parse(await readFile(file, 'utf8')) } catch { throw new Error('权限配置不是有效 JSON') }
  const parsed = policySchema.safeParse(raw)
  if (!parsed.success) throw new Error('权限配置格式无效')
  return parsed.data
}

/** 规则只限制工具是否可进入执行阶段；allow 绝不跳过工具自身的强制审批。 */
export class PermissionPolicy {
  private readonly config: PolicyConfig

  constructor(config: PolicyConfig) { this.config = structuredClone(config) }

  decide(name: string, input: unknown): Decision {
    const command = name === 'run_command' && input && typeof input === 'object' && 'command' in input && typeof input.command === 'string'
      ? 'run_command:' + input.command : undefined
    const matches = (rules: string[]) => rules.some(rule => rule.includes(':')
      ? rule === command
      : rule.endsWith('*') ? name.startsWith(rule.slice(0, -1)) : name === rule)
    // 拒绝优先，询问次之；显式允许仅代表可继续走已有权限检查。
    if (matches(this.config.deny)) return 'deny'
    if (matches(this.config.ask)) return 'ask'
    if (matches(this.config.allow)) return 'allow'
    return this.config.default
  }

  hooks(approve?: Approve): ToolHooks {
    return {
      beforeToolCall: async ({ name, input }, signal) => {
        const decision = this.decide(name, input)
        if (decision === 'deny') return false
        // 这些工具后续已经有更具体的强制逐次审批，避免重复询问。
        const mandatory = name === 'write_file' || name === 'edit_file' || name === 'run_command' || name.startsWith('mcp_')
        if (decision === 'ask' && !mandatory) await requireApproval(approve, { kind: 'tool-policy', tool: name, input }, signal)
      },
    }
  }
}
