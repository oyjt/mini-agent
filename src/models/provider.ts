/** 模型协议与供应商无关，运行时只依赖此接口。 */
export interface ToolCall {
  id: string
  name: string
  arguments: string
}

export interface ToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; content: string; toolCallId: string }

export interface Usage {
  inputTokens: number
  outputTokens: number
  totalTokens: number
}

export interface ModelRequest {
  messages: readonly Message[]
  tools?: readonly ToolDefinition[]
  signal?: AbortSignal
}

export type ModelEvent =
  | { type: 'text-delta'; text: string }
  | { type: 'tool-call'; call: ToolCall }
  | { type: 'usage'; usage: Usage }
  | { type: 'finish'; reason: string }

export interface ModelResponse {
  message: Extract<Message, { role: 'assistant' }>
  usage?: Usage
  finishReason?: string
}

export interface ModelProvider {
  generate(request: ModelRequest): Promise<ModelResponse>
  stream(request: ModelRequest): AsyncIterable<ModelEvent>
}

/** 将同一套流事件合并为完整模型响应。 */
export async function collectResponse(events: AsyncIterable<ModelEvent>): Promise<ModelResponse> {
  const response: ModelResponse = { message: { role: 'assistant', content: '' } }
  for await (const event of events) {
    if (event.type === 'text-delta') response.message.content += event.text
    if (event.type === 'tool-call') (response.message.toolCalls ??= []).push(event.call)
    if (event.type === 'usage') response.usage = event.usage
    if (event.type === 'finish') response.finishReason = event.reason
  }
  return response
}
