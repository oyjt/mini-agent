import { z } from 'zod'
import { defineTool, ToolRegistry } from './registry.ts'

/** 第一批工具仅包含计算和读取当前 UTC 时间，没有文件、网络或命令执行权限。 */
export function createBuiltinRegistry(): ToolRegistry {
  return new ToolRegistry()
    .register(defineTool({
      name: 'calculator',
      description: '执行两个有限数值的加减乘除运算。',
      schema: z.strictObject({
        operation: z.enum(['add', 'subtract', 'multiply', 'divide']),
        a: z.number().finite(), b: z.number().finite(),
      }),
      execute({ operation, a, b }) {
        if (operation === 'divide' && b === 0) throw new Error('除数不能为零')
        const result = ({ add: () => a + b, subtract: () => a - b, multiply: () => a * b, divide: () => a / b })[operation]()
        if (!Number.isFinite(result)) throw new Error('计算结果不是有限数值')
        return { result }
      },
    }))
    .register(defineTool({
      name: 'current_time',
      description: '返回当前 UTC 时间的 ISO 8601 字符串。',
      schema: z.strictObject({}),
      execute() { return { utc: new Date().toISOString() } },
    }))
}
