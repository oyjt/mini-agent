import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { ChatSession } from '../core/session.ts'
import { OpenAIProvider } from '../models/openai.ts'
import type { Usage } from '../models/provider.ts'

const help = `mini-agent 0.1 — Mini Chat
Usage:
  pnpm chat [--model MODEL] [--system PROMPT] [--usage] [message]
  node --env-file=.env src/cli/index.ts [message]
Environment: OPENAI_API_KEY, OPENAI_MODEL, OPENAI_BASE_URL (optional)
Interactive commands: /clear, /exit. Ctrl+C cancels the active response or exits.
`

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      model: { type: 'string', short: 'm' },
      system: { type: 'string' },
      usage: { type: 'boolean' },
    },
  })
  if (values.help) { console.log(help); return }
  const provider = new OpenAIProvider({
    apiKey: process.env.OPENAI_API_KEY ?? '',
    model: values.model ?? process.env.OPENAI_MODEL ?? '',
    baseUrl: process.env.OPENAI_BASE_URL,
    includeUsage: values.usage,
  })
  const session = new ChatSession(provider, values.system)
  let active: AbortController | undefined
  let closeInput: (() => void) | undefined
  const interrupt = () => {
    if (active) active.abort(new Error('Cancelled'))
    else { process.exitCode = 130; closeInput?.() }
  }
  process.on('SIGINT', interrupt)

  async function turn(message: string): Promise<void> {
    active = new AbortController()
    let usage: Usage | undefined
    try {
      for await (const event of session.send(message, active.signal)) {
        if (event.type === 'text-delta') process.stdout.write(event.text)
        if (event.type === 'usage') usage = event.usage
      }
      process.stdout.write('\n')
      if (values.usage && usage) process.stderr.write('Tokens: ' + usage.totalTokens + '\n')
    } finally {
      active = undefined
    }
  }

  try {
    if (positionals.length) {
      await turn(positionals.join(' '))
      return
    }
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) })
    closeInput = () => rl.close()
    const onInterrupt = () => { if (active) active.abort(new Error('Cancelled')); else rl.close() }
    rl.on('SIGINT', onInterrupt)
    try {
      if (process.stdin.isTTY) {
        console.log('Mini Chat — /clear to reset, /exit to quit.')
        rl.setPrompt('You > ')
        rl.prompt()
      }
      for await (const line of rl) {
        if (line.trim() === '/exit') break
        if (line.trim() === '/clear') { session.reset(); console.log('Session cleared.') }
        else if (line.trim()) {
          try { await turn(line) }
          catch (error) { console.error('\n' + (error instanceof Error ? error.message : 'Model error')) }
        }
        if (process.stdin.isTTY) rl.prompt()
      }
    } finally {
      rl.close()
    }
  } finally {
    process.off('SIGINT', interrupt)
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Unexpected error')
  process.exitCode = 1
})
