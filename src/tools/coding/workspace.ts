import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep, win32 } from 'node:path'
import { ToolError } from '../errors.ts'

const MAX_FILE_BYTES = 256 * 1024
const MAX_ENTRIES = 2000

function fail(message: string): never { throw new ToolError('EXECUTION_FAILED', message) }

// 只对工作区文件工具生效，不是完整的操作系统沙箱或秘密扫描器。
function blocked(name: string): boolean {
  const lower = name.toLowerCase()
  return ['.git', '.mini-agent-sessions', '.mini-agent-web-dist', 'mcp.local.json', 'permissions.local.json', 'node_modules', '.ssh', '.aws', '.gnupg', '.npmrc', '.netrc', '.codex', '.agents', '.claude', 'dist', 'coverage'].includes(lower)
    || lower.startsWith('.env') && lower !== '.env.example'
    || /(?:\.pem|\.key|\.p12|\.pfx)$/.test(lower)
    || /^(?:id_rsa|id_ed25519|credentials(?:\.json)?|secrets(?:\.json)?|\.git-credentials)$/.test(lower)
}

export class Workspace {
  readonly root: string

  private constructor(root: string) { this.root = root }

  static async create(root: string): Promise<Workspace> {
    const canonical = await realpath(resolve(root))
    if (!(await lstat(canonical)).isDirectory()) fail('工作区必须是目录')
    return new Workspace(canonical)
  }

  /** 禁止绝对路径、上级目录、符号链接以及敏感路径；逐级检查父目录。 */
  async path(input: string, allowMissingLeaf = false): Promise<string> {
    if (!input || input.includes('\0') || isAbsolute(input) || win32.isAbsolute(input) || input.includes(':')) fail('仅允许工作区相对路径')
    const parts = input.split(/[\\/]/).filter(part => part !== '' && part !== '.')
    if (parts.some(part => part === '..' || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) || blocked(part))) fail('路径超出工作区或属于受保护路径')
    let current = this.root
    for (let index = 0; index < parts.length; index++) {
      current = join(current, parts[index]!)
      const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT' && allowMissingLeaf && index === parts.length - 1) return undefined
        throw error
      })
      if (!info) return current
      if (info.isSymbolicLink()) fail('不允许访问符号链接')
      if (index < parts.length - 1 && !info.isDirectory()) fail('父路径不是目录')
      if (!info.isDirectory() && (!info.isFile() || info.nlink !== 1)) fail('不允许访问特殊文件或硬链接')
    }
    const rel = relative(this.root, current)
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) fail('路径超出工作区')
    return current
  }

  display(path: string): string { return relative(this.root, path).split(sep).join('/') || '.' }

  async read(input: string): Promise<string> {
    const path = await this.path(input)
    // O_NOFOLLOW 防止最终文件被替换为符号链接；仍不防御恶意并发目录修改。
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const info = await file.stat()
      if (!info.isFile() || info.nlink !== 1 || info.size > MAX_FILE_BYTES) fail('仅支持不超过 256 KiB 的普通文本文件')
      const buffer = Buffer.alloc(MAX_FILE_BYTES + 1)
      let offset = 0
      while (offset < buffer.length) {
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, null)
        if (!bytesRead) break
        offset += bytesRead
      }
      if (offset > MAX_FILE_BYTES || buffer.subarray(0, offset).includes(0)) fail('文件过大或不是文本文件')
      try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, offset)) }
      catch { fail('仅支持 UTF-8 文本文件') }
    } finally { await file.close() }
  }

  /** 创建新文件，不覆盖已有文件。父目录需已存在。 */
  async create(input: string, content: string): Promise<void> {
    const path = await this.path(input, true)
    const file = await open(path, 'wx')
    try { await file.writeFile(content, 'utf8') }
    finally { await file.close() }
  }

  /** 重新核对原文件，避免审批期间覆盖用户的修改。 */
  async replace(input: string, original: string, updated: string): Promise<void> {
    const path = await this.path(input)
    const file = await open(path, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const info = await file.stat()
      if (!info.isFile() || info.nlink !== 1 || info.size > MAX_FILE_BYTES) fail('文件不符合编辑要求')
      const buffer = Buffer.alloc(MAX_FILE_BYTES + 1)
      let offset = 0
      while (offset < buffer.length) {
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      if (offset > MAX_FILE_BYTES || !buffer.subarray(0, offset).equals(Buffer.from(original))) fail('文件已变化，请重新读取后编辑')
      const data = Buffer.from(updated)
      if (data.length > MAX_FILE_BYTES) fail('编辑后文件超过大小限制')
      let written = 0
      while (written < data.length) {
        const result = await file.write(data, written, data.length - written, written)
        if (!result.bytesWritten) fail('文件写入失败')
        written += result.bytesWritten
      }
      await file.truncate(data.length)
    } finally { await file.close() }
  }

  /** 遍历有界目录，跳过链接、敏感目录和特殊文件。 */
  async walk(input: string, visit: (path: string, directory: boolean) => boolean | Promise<boolean>, signal?: AbortSignal): Promise<boolean> {
    const start = await this.path(input)
    if (!(await lstat(start)).isDirectory()) fail('搜索或列举的路径必须是目录')
    const queue = [start]
    let seen = 0
    for (let index = 0; index < queue.length; index++) {
      signal?.throwIfAborted()
      const dir = await this.path(this.display(queue[index]!))
      // 流式枚举目录，避免巨大目录在遍历上限生效前一次性载入内存。
      const entries = await opendir(dir)
      for await (const entry of entries) {
        signal?.throwIfAborted()
        if (++seen > MAX_ENTRIES) return true
        if (blocked(entry.name) || entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory())) continue
        const path = join(dir, entry.name)
        const info = await lstat(path)
        if (info.isSymbolicLink() || (!info.isDirectory() && (!info.isFile() || info.nlink !== 1))) continue
        if (await visit(this.display(path), info.isDirectory())) return true
        if (info.isDirectory()) queue.push(path)
      }
    }
    return false
  }
}
