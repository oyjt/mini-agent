import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, writeFile, readFile, rm, mkdir, symlink, link } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Workspace } from '../src/tools/coding/workspace.ts'
import { createCodingRegistry } from '../src/tools/coding/index.ts'
import { ToolExecutor } from '../src/tools/executor.ts'
import type { Approve } from '../src/tools/coding/permission.ts'
import type { ToolContext } from '../src/tools/registry.ts'

describe('Coding Agent 工作区与审批', () => {
  let directory: string, outside: string, workspace: Workspace
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mini-agent-code-'))
    outside = await mkdtemp(join(tmpdir(), 'mini-agent-outside-'))
    workspace = await Workspace.create(directory)
    await mkdir(join(directory, 'src'))
    await writeFile(join(directory, 'src', 'index.ts'), 'const value = 1\n// hello\nconst other = 1\n')
    await writeFile(join(directory, '.env'), 'MOCK_SECRET=hidden')
    await writeFile(join(outside, 'secret.txt'), 'outside')
  })
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  })

  function call(name: string, args: unknown, approve?: Approve, context?: ToolContext) {
    return new ToolExecutor(createCodingRegistry(workspace, approve)).execute({ id: 'test', name, arguments: JSON.stringify(args) }, context)
  }

  it('列举、分页读取和按字面搜索，跳过受保护路径', async () => {
    expect(await call('list_files', {})).toEqual({ ok: true, value: { entries: [{ path: 'src', type: 'directory' }, { path: 'src/index.ts', type: 'file' }], truncated: false } })
    expect(await call('read_file', { path: 'src/index.ts', startLine: 2, lineCount: 1 })).toEqual({
      ok: true, value: { path: 'src/index.ts', totalLines: 4, lines: [{ line: 2, text: '// hello' }], nextLine: 3 },
    })
    expect(await call('search_files', { query: 'hello' })).toEqual({ ok: true, value: { matches: [{ path: 'src/index.ts', line: 2, text: '// hello' }], truncated: false } })
    expect(await call('search_files', { query: 'MOCK_SECRET' })).toEqual({ ok: true, value: { matches: [], truncated: false } })
  })

  it('拒绝绝对路径、上级路径、Windows 路径和敏感文件', async () => {
    for (const path of [join(outside, 'secret.txt'), '../secret.txt', 'src/../.env', '.env', '.ENV.local', '.env.', 'C:\\secret', '..\\secret', 'src/index.ts:stream']) {
      expect(await call('read_file', { path })).toMatchObject({ ok: false })
    }
  })

  it.skipIf(process.platform === 'win32')('拒绝文件链接、目录链接和硬链接', async () => {
    await symlink(join(outside, 'secret.txt'), join(directory, 'alias.txt'))
    await symlink(outside, join(directory, 'alias-dir'))
    await link(join(outside, 'secret.txt'), join(directory, 'hard.txt'))
    for (const path of ['alias.txt', 'alias-dir/secret.txt', 'hard.txt']) {
      expect(await call('read_file', { path })).toMatchObject({ ok: false })
      expect(await call('edit_file', { path, oldText: 'outside', newText: 'changed' }, () => true)).toMatchObject({ ok: false })
    }
    expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('outside')
  })

  it('不授权时创建、编辑、执行命令均被拒绝', async () => {
    expect(await call('write_file', { path: 'new.txt', content: 'new' })).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' })
    expect(await call('edit_file', { path: 'src/index.ts', oldText: 'hello', newText: 'bye' }, () => false)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' })
    expect(await call('run_command', { command: process.execPath, args: ['--version'] })).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' })
    expect(await readFile(join(directory, 'src/index.ts'), 'utf8')).toContain('hello')
    await expect(readFile(join(directory, 'new.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('创建新文件须批准，且不覆盖既有文件；每次操作重新审批', async () => {
    const approve = vi.fn<Approve>().mockReturnValueOnce(true).mockReturnValueOnce(false).mockReturnValueOnce(true)
    expect(await call('write_file', { path: 'new.txt', content: 'first' }, approve)).toMatchObject({ ok: true })
    expect(await call('write_file', { path: 'second.txt', content: 'second' }, approve)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' })
    expect(await call('write_file', { path: 'new.txt', content: 'overwrite' }, approve)).toMatchObject({ ok: false })
    expect(await readFile(join(directory, 'new.txt'), 'utf8')).toBe('first')
    expect(approve).toHaveBeenNthCalledWith(1, { kind: 'write', path: join(workspace.root, 'new.txt'), content: 'first' }, undefined)
  })

  it('精确编辑只允许唯一匹配，审批时展示原文本和新文本', async () => {
    const approve = vi.fn<Approve>(() => true)
    expect(await call('edit_file', { path: 'src/index.ts', oldText: '1', newText: '2' }, approve)).toMatchObject({ ok: false })
    expect(approve).not.toHaveBeenCalled()
    expect(await call('edit_file', { path: 'src/index.ts', oldText: 'hello', newText: '你好' }, approve)).toMatchObject({ ok: true })
    expect(approve).toHaveBeenCalledWith({ kind: 'edit', path: join(workspace.root, 'src', 'index.ts'), before: 'hello', after: '你好' }, undefined)
    expect(await readFile(join(directory, 'src/index.ts'), 'utf8')).toBe('const value = 1\n// 你好\nconst other = 1\n')
  })

  it('审批期间文件变化时拒绝覆盖', async () => {
    const result = await call('edit_file', { path: 'src/index.ts', oldText: 'hello', newText: 'bye' }, async () => {
      await writeFile(join(directory, 'src/index.ts'), 'user change')
      return true
    })
    expect(result).toMatchObject({ ok: false, message: '文件已变化，请重新读取后编辑' })
    expect(await readFile(join(directory, 'src/index.ts'), 'utf8')).toBe('user change')
  })

  it('命令在指定 cwd 运行，参数不经 shell，且不继承 API Key', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'dummy-test-key')
    try {
      const result = await call('run_command', { command: process.execPath, args: ['-e', 'console.log(process.cwd());console.log(process.argv[1]);console.log(process.env.OPENAI_API_KEY)', 'a; b && c'] }, () => true)
      expect(result).toMatchObject({ ok: true, value: { exitCode: 0, stdout: workspace.root + '\na; b && c\nundefined\n', truncated: false, timedOut: false } })
    } finally { vi.unstubAllEnvs() }
  })

  it('返回非零退出码，并限制命令输出和时间', async () => {
    expect(await call('run_command', { command: process.execPath, args: ['-e', 'process.exit(7)'] }, () => true)).toMatchObject({ ok: true, value: { exitCode: 7 } })
    expect(await call('run_command', { command: process.execPath, args: ['-e', 'console.log("x".repeat(3000))'] }, () => true)).toMatchObject({ ok: true, value: { truncated: true } })
    expect(await call('run_command', { command: process.execPath, args: ['-e', 'setInterval(()=>{}, 1000)'], timeoutMs: 100 }, () => true)).toMatchObject({ ok: true, value: { timedOut: true } })
  })

  it('取消审批不会产生文件', async () => {
    const controller = new AbortController()
    const result = call('write_file', { path: 'cancelled.txt', content: 'no' }, () => {
      controller.abort(new Error('已取消'))
      return true
    }, { signal: controller.signal })
    await expect(result).rejects.toThrow('已取消')
    await expect(readFile(join(directory, 'cancelled.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('限制二进制文件、大文件以及搜索结果长度', async () => {
    await writeFile(join(directory, 'binary.txt'), Buffer.from([0, 1, 2]))
    await writeFile(join(directory, 'huge.txt'), 'x'.repeat(256 * 1024 + 1))
    expect(await call('read_file', { path: 'binary.txt' })).toMatchObject({ ok: false })
    expect(await call('read_file', { path: 'huge.txt' })).toMatchObject({ ok: false })
    expect(await call('search_files', { query: 'const', limit: 1 })).toMatchObject({ ok: true, value: { truncated: true } })
  })
})
