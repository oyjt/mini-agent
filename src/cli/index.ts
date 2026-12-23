import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { ChatSession } from '../core/session.ts'
import { OpenAIProvider } from '../models/openai.ts'
import { createBuiltinRegistry } from '../tools/builtin.ts'
import type { Usage } from '../models/provider.ts'

const help = `mini-agent 0.2 — Mini Agent
用法：
  pnpm dev [消息]
  pnpm chat [--model MODEL] [--system PROMPT] [--usage] [消息]
  pnpm chat --chat-only                     关闭工具，仅文本对话
  pnpm chat --max-steps 8                   限制每轮模型调用次数
配置：OPENAI_API_KEY、OPENAI_MODEL、OPENAI_BASE_URL（可选）
启动时自动加载项目根目录 .env；已导出的环境变量优先。
交互命令：/clear 清空会话，/exit 退出。Ctrl+C 取消当前响应或退出。
`

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      model: { type: 'string', short: 'm' },
      system: { type: 'string' },
      usage: { type: 'boolean' },
      'chat-only': { type: 'boolean' },
      'max-steps': { type: 'string' },
    },
  })
  if (values.help) { console.log(help); return }
  const provider = new OpenAIProvider({
    apiKey: process.env.OPENAI_API_KEY ?? '',
    model: values.model ?? process.env.OPENAI_MODEL ?? '',
    baseUrl: process.env.OPENAI_BASE_URL,
    includeUsage: values.usage,
  })
  const session = new ChatSession(provider, values.system, {
    registry: values['chat-only'] ? undefined : createBuiltinRegistry(),
    maxSteps: values['max-steps'] === undefined ? undefined : Number(values['max-steps']),
  })
  let active: AbortController | undefined
  let closeInput: (() => void) | undefined
  const interrupt = () => {
    if (active) active.abort(new Error('已取消'))
    else { process.exitCode = 130; closeInput?.() }
  }
  process.on('SIGINT', interrupt)

  async function turn(message: string): Promise<void> {
    active = new AbortController()
    let usage: Usage | undefined
    let sawUsage = false
    try {
      for await (const event of session.send(message, active.signal)) {
        if (event.type === 'text-delta') process.stdout.write(event.text)
        if (event.type === 'tool-start') process.stderr.write('\n[工具] ' + event.name + ' 开始执行\n')
        if (event.type === 'tool-result') process.stderr.write('[工具] ' + event.name + ' ' + (event.result.ok ? '执行成功' : event.result.message) + '\n')
        if (event.type === 'usage') {
          sawUsage = true
          usage = {
            inputTokens: (usage?.inputTokens ?? 0) + event.usage.inputTokens,
            outputTokens: (usage?.outputTokens ?? 0) + event.usage.outputTokens,
            totalTokens: (usage?.totalTokens ?? 0) + event.usage.totalTokens,
          }
        }
        if (event.type === 'finish' && event.reason !== 'stop') process.stderr.write('\n[模型] 结束原因：' + event.reason + '\n')
      }
      process.stdout.write('\n')
      if (values.usage && sawUsage && usage) process.stderr.write('模型已返回的 Token 总计：' + usage.totalTokens + '\n')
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
    const onInterrupt = () => { if (active) active.abort(new Error('已取消')); else rl.close() }
    rl.on('SIGINT', onInterrupt)
    try {
      if (process.stdin.isTTY) {
        console.log(values['chat-only'] ? 'Mini Chat：纯文本对话模式' : 'Mini Agent：工具调用模式')
        console.log('/clear 清空会话，/exit 退出。')
        rl.setPrompt('你 > ')
        rl.prompt()
      }
      for await (const line of rl) {
        if (line.trim() === '/exit') break
        if (line.trim() === '/clear') { session.reset(); console.log('会话已清空。') }
        else if (line.trim()) {
          try { await turn(line) }
          catch (error) { console.error('\n' + (error instanceof Error ? error.message : '模型调用出错')) }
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
  console.error(error instanceof Error ? error.message : '发生未知错误')
  process.exitCode = 1
})
