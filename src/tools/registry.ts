import { z } from 'zod'
import type { ToolDefinition } from '../models/provider.ts'

export interface ToolContext {
  signal?: AbortSignal
}

export interface RegisteredTool {
  definition: ToolDefinition
  validate(input: unknown): { success: true; data: unknown } | { success: false }
  execute(input: unknown, context: ToolContext): Promise<unknown>
}

/** 单一 Schema 同时服务于模型参数定义和运行时校验。 */
export function defineTool<T extends z.ZodType>(options: {
  name: string
  description: string
  schema: T
  execute(input: z.output<T>, context: ToolContext): unknown | Promise<unknown>
}): RegisteredTool {
  const schema = z.toJSONSchema(options.schema, { target: 'draft-07', io: 'input' })
  if (schema.type !== 'object') throw new Error('工具参数 Schema 必须是对象')
  const { $schema: _dialect, ...inputSchema } = schema
  return {
    definition: { name: options.name, description: options.description, inputSchema },
    validate(input) {
      const result = options.schema.safeParse(input)
      return result.success ? { success: true, data: result.data } : { success: false }
    },
    async execute(input, context) {
      // 仅由执行器在校验成功后调用。
      context.signal?.throwIfAborted()
      return options.execute(input as z.output<T>, context)
    },
  }
}

export class ToolRegistry {
  private readonly tools = new Map<string, RegisteredTool>()

  register(tool: RegisteredTool): this {
    const { name } = tool.definition
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) throw new Error('工具名称无效')
    if (this.tools.has(name)) throw new Error('工具名称已注册：' + name)
    this.tools.set(name, tool)
    return this
  }

  get(name: string): RegisteredTool | undefined { return this.tools.get(name) }

  getDefinitions(): ToolDefinition[] {
    return [...this.tools.values()].map(tool => structuredClone(tool.definition))
  }
}
