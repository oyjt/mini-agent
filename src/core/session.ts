import type { Message, ModelEvent, ModelProvider } from '../models/provider.ts'

/** A session commits a turn only after its model stream completes successfully. */
export class ChatSession {
  private messages: Message[]
  private readonly provider: ModelProvider
  private readonly system: string
  private busy = false

  constructor(provider: ModelProvider, system = 'You are a helpful assistant.') {
    this.provider = provider
    this.system = system
    this.messages = this.initialMessages()
  }

  private initialMessages(): Message[] {
    return this.system ? [{ role: 'system', content: this.system }] : []
  }

  get history(): readonly Message[] {
    return this.messages.map(message => ({ ...message }))
  }

  reset(): void {
    if (this.busy) throw new Error('Cannot reset during a turn')
    this.messages = this.initialMessages()
  }

  async *send(text: string, signal?: AbortSignal): AsyncGenerator<ModelEvent> {
    if (this.busy) throw new Error('A turn is already running')
    if (!text.trim()) throw new Error('Message must not be empty')
    signal?.throwIfAborted()
    this.busy = true
    const user: Message = { role: 'user', content: text }
    let answer = ''
    let finished = false
    try {
      for await (const event of this.provider.stream({ messages: [...this.history, user], signal })) {
        signal?.throwIfAborted()
        if (event.type === 'text-delta') answer += event.text
        if (event.type === 'finish') finished = true
        yield event
      }
      signal?.throwIfAborted()
      if (!finished) throw new Error('Model stream did not finish')
      this.messages.push(user, { role: 'assistant', content: answer })
    } finally {
      this.busy = false
    }
  }
}
