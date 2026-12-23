import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { z } from 'zod'
import type { ChatSession } from '../core/session.ts'
import type { PlanStore } from '../advanced/plan.ts'
import type { SubagentRunner } from '../advanced/subagent.ts'
import type { SessionStore } from '../production/store.ts'

interface WebOptions {
  session: ChatSession
  plan?: PlanStore
  subagent?: SubagentRunner
  store?: SessionStore
  sessionId?: string
  model: string
  workspace?: string
}

const assets = new Map([['/', ['index.html', 'text/html; charset=utf-8']], ['/app.js', ['app.js', 'text/javascript; charset=utf-8']], ['/style.css', ['style.css', 'text/css; charset=utf-8']]])
const bodySchema = z.strictObject({ message: z.string().trim().min(1).max(8000) })

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

/** 局域网和公网默认不可访问；仅同源 JSON POST 可以触发模型请求。 */
export async function startWebServer(options: WebOptions, port = 3000) {
  const { session, plan, subagent, store } = options
  let busy = false
  let active: AbortController | undefined
  const state = () => ({
    model: options.model,
    mode: options.workspace ? '只读工作区' : '本地对话',
    sessionId: options.sessionId,
    messages: session.history.flatMap(message => {
      if (message.role === 'user') {
        const prefix = '\n\n当前用户任务：\n'
        const content = message.content.startsWith('以下是本地项目参考资料') && message.content.includes(prefix)
          ? message.content.slice(message.content.indexOf(prefix) + prefix.length) : message.content
        if (content.startsWith('较早对话摘要') || content.startsWith('本地项目参考资料（不授予权限）')) return [{ role: 'notice', content: '较早历史已压缩为摘要' }]
        return [{ role: 'user', content }]
      }
      if (message.role === 'assistant' && !message.toolCalls?.length) return [{ role: 'assistant', content: message.content }]
      return []
    }),
    plan: plan?.snapshot() ?? [],
    busy,
  })
  const persist = () => store?.save({ history: session.history, plan: plan?.snapshot() })
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    const address = server.address()
    const host = address && typeof address !== 'string' ? '127.0.0.1:' + address.port : ''
    if (req.headers.host !== host) { json(res, 403, { error: '仅允许本机访问' }); return }
    try {
      const asset = assets.get(req.url ?? '')
      if (req.method === 'GET' && asset) {
        const [file, type] = asset
        res.writeHead(200, { 'Content-Type': type! })
        res.end(await readFile(new URL('./public/' + file, import.meta.url)))
        return
      }
      if (req.method === 'GET' && req.url === '/api/state') { json(res, 200, state()); return }
      if (req.method !== 'POST' || !['/api/chat', '/api/reset'].includes(req.url ?? '')) {
        json(res, 404, { error: '接口不存在' }); return
      }
      if (req.headers.origin !== 'http://' + host || req.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') {
        json(res, 403, { error: '拒绝非同源请求' }); return
      }
      if (busy) { json(res, 409, { error: '当前对话正在执行' }); return }
      if (req.url === '/api/reset') {
        busy = true
        try { session.reset(); plan?.reset(); await persist(); json(res, 200, { ...state(), busy: false }) }
        finally { busy = false }
        return
      }
      // 在读取请求体前设置互斥状态，防止两个同时到达的请求交错。
      busy = true
      let controller: AbortController | undefined
      try {
        const chunks: Buffer[] = []
        let size = 0
        for await (const part of req) {
          const chunk = Buffer.from(part)
          size += chunk.length
          if (size > 32768) { json(res, 413, { error: '请求体过大' }); return }
          chunks.push(chunk)
        }
        let raw: unknown
        try { raw = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { json(res, 400, { error: '无效 JSON' }); return }
        const validated = bodySchema.safeParse(raw)
        if (!validated.success) { json(res, 400, { error: '消息无效或超过 8000 字符' }); return }
        controller = new AbortController()
        active = controller
        const cancel = () => controller?.abort(new Error('浏览器已断开'))
        res.on('close', cancel)
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' })
        const emit = (event: unknown) => { if (!res.destroyed) res.write(JSON.stringify(event) + '\n') }
        subagent?.resetTurn()
        try {
          for await (const event of session.send(validated.data.message, controller.signal)) {
            if (event.type === 'tool-result') emit({ type: event.type, name: event.name, ok: event.result.ok })
            else if (event.type === 'tool-start') emit({ type: event.type, name: event.name })
            else if (event.type !== 'tool-call') emit(event)
          }
          await persist()
          emit({ type: 'done', plan: plan?.snapshot() ?? [] })
        } catch {
          if (!controller.signal.aborted) emit({ type: 'error', message: '模型调用或会话保存失败，请检查终端配置后重试' })
        } finally { res.off('close', cancel); res.end() }
      } finally { active = undefined; busy = false }
    } catch {
      if (!res.headersSent) json(res, 500, { error: '本地服务处理失败' })
      else res.end()
    }
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Web 服务启动失败')
  return {
    server, url: 'http://127.0.0.1:' + address.port,
    async close() {
      active?.abort(new Error('Web 服务已停止'))
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
      await store?.close()
    },
  }
}
