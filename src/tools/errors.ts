/** 仅用于运行时主动生成的安全错误；不直接向模型暴露系统异常。 */
export class ToolError extends Error {
  readonly code: 'PERMISSION_DENIED' | 'EXECUTION_FAILED'

  constructor(code: ToolError['code'], message: string) {
    super(message)
    this.code = code
  }
}
