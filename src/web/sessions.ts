import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { ChatSession } from '../core/session.ts'
import type { PlanStore } from '../advanced/plan.ts'
import type { SubagentRunner } from '../advanced/subagent.ts'
import type { Message } from '../models/provider.ts'
import { SessionStore } from '../production/store.ts'
import type { WebTurn, ToolTrace, WebSessionInfo } from './contracts.ts'

export interface RuntimeSession { session: ChatSession; plan?: PlanStore; subagent?: SubagentRunner }
export interface ActiveSession extends RuntimeSession { id: string; title: string; turns: WebTurn[]; savedAt: string; store?: SessionStore }

const traceSchema = z.strictObject({ id: z.string().max(500), name: z.string().max(64), step: z.number().int().min(0).max(100), detail: z.string().max(250).optional(), status: z.enum(['running','success','error']), durationMs: z.number().nonnegative().optional(), code: z.string().max(100).optional() })
const turnsSchema = z.array(z.strictObject({ id: z.string().max(64), user: z.string().max(8000), assistant: z.string().max(192000), createdAt: z.string(), tools: z.array(traceSchema).max(100), durationMs: z.number().nonnegative().optional(), tokens: z.number().nonnegative().optional(), compacted: z.number().nonnegative().optional() })).max(80)

export function displayUser(content: string): string {
  const prefix = '\n\n当前用户任务：\n'
  return content.startsWith('以下是本地项目参考资料') && content.includes(prefix) ? content.slice(content.indexOf(prefix) + prefix.length) : content
}

export function safeDetail(name: string, raw: string): string | undefined {
  if (raw.length > 16384) return undefined
  try {
    const input = JSON.parse(raw)
    if (['read_file','list_files','search_files'].includes(name) && typeof input.path === 'string') {
      const path = input.path
      // 只显示受限相对路径，不展示文本搜索词、文件内容或任意参数。
      if (path.length <= 200 && !/[\x00-\x1f\x7f]/.test(path) && !/^[/\\]|:/.test(path) && !path.split(/[/\\]/).includes('..') && !/\.env|\.git(?:[/\\]|$)|\.mini-agent-sessions/i.test(path)) return path
    }
    if (name === 'calculator' && ['add','subtract','multiply','divide'].includes(input.operation)) return input.operation
    if (name === 'delegate_task' && ['explore','review'].includes(input.role)) return input.role
    if (name === 'load_skill' && typeof input.name === 'string' && /^[a-z0-9-]{1,64}$/.test(input.name)) return input.name
  } catch { /* 参数无效时只显示工具名 */ }
  return undefined
}

/** 兼容上一版本仅保存核心消息链的会话；已压缩历史不凭空重建。 */
export function restoreTurns(history: readonly Message[], savedAt = new Date().toISOString()): WebTurn[] {
  const turns: WebTurn[] = []
  let current: WebTurn | undefined
  let step = 0
  for (const msg of history) {
    if (msg.role === 'user') {
      const user = displayUser(msg.content)
      if (user.startsWith('较早对话摘要') || user.startsWith('本地项目参考资料（不授予权限）')) continue
      current = { id: randomUUID(), user: user.slice(0,8000), assistant: '', createdAt: savedAt, tools: [] }
      step = 0
    } else if (current && msg.role === 'assistant') {
      current.assistant = (current.assistant + msg.content).slice(0,192000)
      if (msg.toolCalls?.length) {
        step++
        for (const call of msg.toolCalls) current.tools.push({ id: call.id, name: call.name, step, detail: safeDetail(call.name,call.arguments), status: 'running' })
      } else { turns.push(current); current = undefined }
    } else if (current && msg.role === 'tool') {
      const tool = current.tools.find(t=>t.id===msg.toolCallId)
      if (tool) { try { const value=JSON.parse(msg.content);tool.status=value.ok===true?'success':'error';if(!value.ok&&typeof value.code==='string')tool.code=value.code.slice(0,100) } catch {tool.status='error'} }
    }
  }
  return boundTurns(turns)
}

export function boundTurns(turns: WebTurn[]): WebTurn[] {
  const result = turns.slice(-80)
  while (result.length > 1 && Buffer.byteLength(JSON.stringify(result)) > 400 * 1024) result.shift()
  return result
}

export class WebSessionManager {
  private readonly live = new Map<string, ActiveSession>()
  private readonly factory: () => RuntimeSession
  private readonly directory: string
  private readonly scope: string
  readonly persistent: boolean
  private selected!: ActiveSession

  private constructor(directory: string, scope: string, factory: () => RuntimeSession, persistent: boolean) {
    this.directory=directory; this.scope=scope; this.factory=factory; this.persistent=persistent
  }
  static async start(directory: string, scope: string, factory: () => RuntimeSession, initial?: string, persistent = true) {
    const manager = new WebSessionManager(directory,scope,factory,persistent)
    try {
      const recent = persistent ? await SessionStore.list(directory,scope) : []
      manager.selected = await manager.open(initial ?? recent[0]?.id ?? 'web-'+randomUUID())
      return manager
    } catch(error) { await manager.close(); throw error }
  }
  get current(): ActiveSession { return this.selected }

  async list(): Promise<WebSessionInfo[]> {
    if (this.persistent) return SessionStore.list(this.directory,this.scope)
    return [...this.live.values()].map(({id,title,savedAt})=>({id,title,savedAt})).sort((a,b)=>b.savedAt.localeCompare(a.savedAt))
  }

  private async open(id:string): Promise<ActiveSession> {
    const cached=this.live.get(id)
    if(cached)return cached
    const runtime=this.factory()
    const store=this.persistent?await SessionStore.open(this.directory,id,this.scope):undefined
    try{
      const saved=await store?.load()
      if(saved){runtime.session.restore(saved.history);runtime.plan?.restore(saved.plan)}
      const parsed=turnsSchema.safeParse(saved?.metadata?.turns)
      const turns=parsed.success?boundTurns(parsed.data):restoreTurns(runtime.session.history)
      const title=typeof saved?.metadata?.title==='string'?saved.metadata.title.slice(0,100):turns[0]?.user.replace(/\s+/g,' ').slice(0,48)||'新对话'
      const item={...runtime,id,title,turns,savedAt:new Date().toISOString(),store}
      if(!saved)await this.persist(item)
      if(!this.persistent)this.live.set(id,item)
      return item
    }catch(error){await store?.close();throw error}
  }

  async persist(item=this.selected) {
    item.savedAt=new Date().toISOString()
    await item.store?.save({history:item.session.history,plan:item.plan?.snapshot(),metadata:{title:item.title,turns:boundTurns(item.turns)}})
  }
  async select(id:string) {
    if(id===this.selected.id)return
    if(!(await this.list()).some(item=>item.id===id))throw new Error('会话不存在或属于其他运行配置')
    const next=await this.open(id);const previous=this.selected;this.selected=next;await previous.store?.close()
  }
  async create() {
    const next=await this.open('web-'+randomUUID());const previous=this.selected;this.selected=next;await previous.store?.close()
  }
  async rename(title:string) {
    this.selected.title=title.trim().slice(0,100)
    await this.persist()
  }
  async commit(turn:WebTurn) {
    const item=this.selected
    if(item.title==='新对话')item.title=turn.user.replace(/\s+/g,' ').slice(0,48)||'新对话'
    item.turns=boundTurns([...item.turns,turn])
    await this.persist()
  }
  async reset() {
    const item=this.selected
    item.session.reset();item.plan?.reset();item.turns=[];item.title='新对话'
    await this.persist()
  }
  async remove() {
    const previous=this.selected
    const candidates=(await this.list()).filter(i=>i.id!==previous.id)
    const next=await this.open(candidates[0]?.id??'web-'+randomUUID())
    try { if(previous.store)await previous.store.remove();else this.live.delete(previous.id) }
    catch(error){await next.store?.close();throw error}
    this.selected=next
  }
  async close(){await this.selected?.store?.close()}
}
