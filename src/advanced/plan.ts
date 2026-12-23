import { z } from 'zod'
import { defineTool, type ToolRegistry } from '../tools/registry.ts'

const planSchema = z.array(z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,24}$/),
  title: z.string().trim().min(1).max(160),
  status: z.enum(['pending', 'in_progress', 'completed']),
})).min(1).max(8).refine(steps => new Set(steps.map(step => step.id)).size === steps.length && steps.filter(step => step.status === 'in_progress').length <= 1)

export type PlanStep = z.output<typeof planSchema>[number]

export function parsePlan(value: unknown): PlanStep[] {
  if (Array.isArray(value) && value.length === 0) return []
  const parsed = planSchema.safeParse(value)
  if (!parsed.success) throw new Error('会话计划格式无效')
  return parsed.data
}

/** 计划属于主会话，可跨轮更新，但它不是权限或执行结果。 */
export class PlanStore {
  private steps: PlanStep[] = []
  private readonly onChange?: (steps: PlanStep[]) => void

  constructor(onChange?: (steps: PlanStep[]) => void) { this.onChange = onChange }
  snapshot(): PlanStep[] { return structuredClone(this.steps) }
  reset(): void { this.steps = [] }
  restore(value: unknown): void { this.steps = parsePlan(value) }

  register(registry: ToolRegistry): void {
    registry.register(defineTool({
      name: 'update_plan',
      description: '为复杂任务创建或更新全部计划步骤（最多 8 步，ID 唯一且最多一个进行中）。仅记录进度，不执行步骤。',
      schema: z.strictObject({ steps: planSchema }),
      execute: ({ steps }) => {
        this.steps = structuredClone(steps)
        try { this.onChange?.(this.snapshot()) } catch { /* 显示失败不改变计划状态 */ }
        return { steps: this.snapshot() }
      },
    })).register(defineTool({
      name: 'get_plan',
      description: '读取当前会话的计划和每一步状态。',
      schema: z.strictObject({}),
      execute: () => ({ steps: this.snapshot() }),
    }))
  }
}
