import { createHash, randomUUID } from 'node:crypto'
import { mkdir, lstat, open, readFile, rename, rm, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import type { Message } from '../models/provider.ts'
import { parsePlan, type PlanStep } from '../advanced/plan.ts'
import { validateHistory } from './history.ts'

const maxBytes = 2 * 1024 * 1024
const envelope = z.strictObject({
  version: z.literal(1), id: z.string(), scope: z.string(), savedAt: z.string(),
  history: z.unknown(), plan: z.unknown(),
})

export function sessionScope(config: unknown): string {
  return createHash('sha256').update(JSON.stringify(config)).digest('hex')
}

export interface SavedSession { history: Message[]; plan: PlanStep[] }

async function regularFile(path: string): Promise<boolean> {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.nlink !== 1) throw new Error('会话路径不是普通文件')
    if (info.size > maxBytes) throw new Error('会话文件过大')
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** 文件仅保存在本机。独占锁防止两个运行实例覆盖同一会话。 */
export class SessionStore {
  private readonly file: string
  private readonly lock: string
  private readonly token: string
  private readonly id: string
  private readonly scope: string
  private closed = false

  private constructor(directory: string, id: string, scope: string, token: string) {
    this.file = join(directory, id + '.json')
    this.lock = join(directory, id + '.lock')
    this.id = id
    this.scope = scope
    this.token = token
  }

  static async open(directory: string, id: string, scope: string): Promise<SessionStore> {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw new Error('会话 ID 只能包含字母、数字、下划线和连字符')
    const root = resolve(directory)
    await mkdir(root, { recursive: true, mode: 0o700 })
    const info = await lstat(root)
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('会话目录无效')
    const token = JSON.stringify({ pid: process.pid, id: randomUUID() })
    const store = new SessionStore(root, id, scope, token)
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const lock = await open(store.lock, 'wx', 0o600)
        try { await lock.writeFile(token); await lock.sync() }
        finally { await lock.close() }
        return store
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt) throw new Error('会话锁获取失败，请确认没有其他实例')
        if (!await regularFile(store.lock)) continue
        let previous: string
        try { previous = await readFile(store.lock, 'utf8') } catch { continue }
        let pid: number
        try {
          pid = JSON.parse(previous).pid
          if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error()
        } catch { throw new Error('会话锁损坏，请确认旧进程退出后手动清理锁文件') }
        try { process.kill(pid, 0) }
        catch (probe) {
          if ((probe as NodeJS.ErrnoException).code === 'ESRCH') {
            // 仅本地已退出的进程可恢复；重新核对锁内容。
            if (await readFile(store.lock, 'utf8').catch(() => '') === previous) await unlink(store.lock).catch(() => {})
            continue
          }
        }
        throw new Error('该会话正由另一个实例使用')
      }
    }
    throw new Error('会话锁获取失败')
  }

  async load(): Promise<SavedSession | undefined> {
    if (this.closed) throw new Error('会话存储已关闭')
    if (!await regularFile(this.file)) return undefined
    let raw: unknown
    try { raw = JSON.parse(await readFile(this.file, 'utf8')) } catch { throw new Error('会话文件损坏，未覆盖原文件') }
    const parsed = envelope.safeParse(raw)
    if (!parsed.success || parsed.data.id !== this.id) throw new Error('会话版本或 ID 不匹配')
    if (parsed.data.scope !== this.scope) throw new Error('会话运行配置不匹配，请使用原配置或新的会话 ID')
    return { history: validateHistory(parsed.data.history), plan: parsePlan(parsed.data.plan) }
  }

  async save(value: { history: readonly Message[]; plan?: readonly PlanStep[] }): Promise<void> {
    if (this.closed) throw new Error('会话存储已关闭')
    // 不用保存操作覆盖损坏或运行范围不匹配的记录。
    await this.load()
    const data = JSON.stringify({ version: 1, id: this.id, scope: this.scope, savedAt: new Date().toISOString(), history: validateHistory(value.history), plan: parsePlan(value.plan ?? []) })
    if (Buffer.byteLength(data) > maxBytes) throw new Error('会话超过 2 MiB，未覆盖上次保存')
    const temporary = this.file + '.' + randomUUID() + '.tmp'
    try {
      const file = await open(temporary, 'wx', 0o600)
      try { await file.writeFile(data, 'utf8'); await file.sync() }
      finally { await file.close() }
      await rename(temporary, this.file)
    } finally { await rm(temporary, { force: true }).catch(() => {}) }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    if (await readFile(this.lock, 'utf8').catch(() => '') === this.token) await unlink(this.lock).catch(() => {})
  }
}
