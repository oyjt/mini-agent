import { runSandboxCommand, sandboxImage } from '../../production/sandbox.ts'
import { z } from 'zod'
import { createBuiltinRegistry } from '../builtin.ts'
import { ToolError } from '../errors.ts'
import { defineTool } from '../registry.ts'
import { runCommand } from './command.ts'
import { requireApproval, type Approve } from './permission.ts'
import { Workspace } from './workspace.ts'

const pathSchema = z.string().min(1).max(500)
const textSchema = z.string().max(8000)
const outputBudget = 10000

/** Coding 模式显式启用；所有可变更状态的工具统一经过审批。 */
export function createCodingRegistry(workspace: Workspace, approve?: Approve, sandbox: 'docker' | 'host' = 'host') {
  return createBuiltinRegistry()
    .register(defineTool({
      name: 'list_files',
      description: '递归列举工作区相对目录中的文件和子目录，自动跳过受保护路径。',
      schema: z.strictObject({ path: pathSchema.default('.'), limit: z.number().int().min(1).max(100).default(50) }),
      async execute({ path, limit }, { signal }) {
        const entries: { path: string; type: 'file' | 'directory' }[] = []
        let size = 0
        const truncated = await workspace.walk(path, (name, directory) => {
          const entry = { path: name, type: directory ? 'directory' as const : 'file' as const }
          size += JSON.stringify(entry).length + 1
          if (entries.length >= limit || size > outputBudget) return true
          entries.push(entry)
          return false
        }, signal)
        return { entries, truncated }
      },
    }))
    .register(defineTool({
      name: 'read_file',
      description: '读取工作区 UTF-8 文本文件；指定起始行与行数，行号从 1 开始。',
      schema: z.strictObject({ path: pathSchema, startLine: z.number().int().min(1).default(1), lineCount: z.number().int().min(1).max(200).default(100) }),
      async execute({ path, startLine, lineCount }) {
        const lines = (await workspace.read(path)).split(/\r?\n/)
        const result: { line: number; text: string; truncated?: boolean }[] = []
        let size = 0
        for (let i = startLine - 1; i < Math.min(lines.length, startLine - 1 + lineCount); i++) {
          const line = lines[i]!
          const entry = { line: i + 1, text: line.slice(0, 1500), ...(line.length > 1500 ? { truncated: true } : {}) }
          size += JSON.stringify(entry).length + 1
          if (size > outputBudget) break
          result.push(entry)
        }
        const next = startLine + result.length
        return { path, totalLines: lines.length, lines: result, nextLine: next <= lines.length ? next : null }
      },
    }))
    .register(defineTool({
      name: 'search_files',
      description: '在工作区目录里进行区分大小写的文本字面搜索，返回匹配路径、行号及片段；不使用正则。',
      schema: z.strictObject({ path: pathSchema.default('.'), query: z.string().min(1).max(200), limit: z.number().int().min(1).max(100).default(30) }),
      async execute({ path, query, limit }, { signal }) {
        const matches: { path: string; line: number; text: string }[] = []
        let size = 0
        let files = 0
        const truncated = await workspace.walk(path, async (name, directory) => {
          if (directory) return false
          if (++files > 250) return true
          signal?.throwIfAborted()
          let content: string
          try { content = await workspace.read(name) } catch { return false }
          const lines = content.split(/\r?\n/)
          for (let i = 0; i < lines.length; i++) {
            signal?.throwIfAborted()
            const line = lines[i]!
            const at = line.indexOf(query)
            if (at < 0) continue
            const entry = { path: name, line: i + 1, text: line.slice(Math.max(0, at - 100), at + query.length + 100) }
            size += JSON.stringify(entry).length + 1
            if (matches.length >= limit || size > outputBudget) return true
            matches.push(entry)
          }
          return false
        }, signal)
        return { matches, truncated }
      },
    }))
    .register(defineTool({
      name: 'write_file',
      description: '创建新的工作区文件（不覆盖已有文件、父目录必须存在），需要用户确认。',
      schema: z.strictObject({ path: pathSchema, content: textSchema }),
      async execute({ path, content }, { signal }) {
        const target = await workspace.path(path, true)
        await requireApproval(approve, { kind: 'write', path: target, content }, signal)
        await workspace.create(path, content)
        return { path, bytes: Buffer.byteLength(content) }
      },
    }))
    .register(defineTool({
      name: 'edit_file',
      description: '将文件中唯一匹配的 oldText 精确替换为 newText；保留其余内容，需要用户确认。',
      schema: z.strictObject({ path: pathSchema, oldText: textSchema.min(1), newText: textSchema }),
      async execute({ path, oldText, newText }, { signal }) {
        const target = await workspace.path(path)
        const original = await workspace.read(path)
        const at = original.indexOf(oldText)
        if (at < 0 || original.indexOf(oldText, at + 1) >= 0) throw new ToolError('EXECUTION_FAILED', '原文本必须且只能匹配一次，请重新读取文件')
        const updated = original.slice(0, at) + newText + original.slice(at + oldText.length)
        await requireApproval(approve, { kind: 'edit', path: target, before: oldText, after: newText }, signal)
        await workspace.replace(path, original, updated)
        return { path, bytes: Buffer.byteLength(updated) }
      },
    }))
    .register(defineTool({
      name: 'run_command',
      description: sandbox === 'docker' ? '在隔离 Docker 容器中对只读工作区快照运行程序；无网络，每次需用户确认。' : '在工作区根目录运行一个可执行程序，参数须为数组，不自动经 shell 解析；每次需用户确认。',
      schema: z.strictObject({
        command: z.string().min(1).max(200).refine(value => !value.includes('\0')),
        args: z.array(z.string().max(1000).refine(value => !value.includes('\0'))).max(30).default([]),
        timeoutMs: z.number().int().min(100).max(30000).default(10000),
      }),
      async execute({ command, args, timeoutMs }, { signal }) {
        await requireApproval(approve, { kind: 'command', cwd: workspace.root, command, args, timeoutMs, ...(sandbox === 'docker' ? { sandbox: 'docker' as const, image: sandboxImage } : {}) }, signal)
        if (sandbox === 'docker') return runSandboxCommand(workspace, command, args, timeoutMs, signal)
        return runCommand(command, args, workspace.root, timeoutMs, signal)
      },
    }))
}
