export type Role = 'system' | 'user' | 'assistant'

export interface Message {
  role: Role
  content: string
}

export interface Usage {
  inputTokens: number
  outputTokens: number
  totalTokens: number
}

export interface ModelRequest {
  messages: readonly Message[]
  signal?: AbortSignal
}

export type ModelEvent =
  | { type: 'text-delta'; text: string }
  | { type: 'usage'; usage: Usage }
  | { type: 'finish'; reason: string }

export interface ModelResponse {
  message: Message
  usage?: Usage
  finishReason?: string
}

export interface ModelProvider {
  generate(request: ModelRequest): Promise<ModelResponse>
  stream(request: ModelRequest): AsyncIterable<ModelEvent>
}

/** Assemble the same streamed events into a non-streaming result. */
export async function collectResponse(events: AsyncIterable<ModelEvent>): Promise<ModelResponse> {
  const response: ModelResponse = { message: { role: 'assistant', content: '' } }
  for await (const event of events) {
    if (event.type === 'text-delta') response.message.content += event.text
    if (event.type === 'usage') response.usage = event.usage
    if (event.type === 'finish') response.finishReason = event.reason
  }
  return response
}
