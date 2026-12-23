import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { runCommand } from '../tools/coding/command.ts'
import type { Workspace } from '../tools/coding/workspace.ts'
import { ToolError } from '../tools/errors.ts'

export const sandboxImage = 'node:24-bookworm-slim'

/** 使用现有工作区检查创建只读文本快照，不直接挂载真实项目。 */
export async function createSandboxSnapshot(workspace: Workspace, signal?: AbortSignal): Promise<{ root: string; mount: string }> {
  const root = await mkdtemp(join(tmpdir(), 'mini-agent-sandbox-'))
  const mount = join(root, 'workspace')
  try {
    await mkdir(mount, { mode: 0o755 })
    let bytes = 0
    const truncated = await workspace.walk('.', async (path, directory) => {
      signal?.throwIfAborted()
      if (directory) return false
      let content: string
      try { content = await workspace.read(path) } catch { return false }
      bytes += Buffer.byteLength(content)
      if (bytes > 4 * 1024 * 1024) return true
      const file = join(mount, ...path.split('/'))
      await mkdir(dirname(file), { recursive: true, mode: 0o755 })
      await writeFile(file, content, { mode: 0o644, flag: 'wx' })
      return false
    }, signal)
    if (truncated) throw new ToolError('EXECUTION_FAILED', '沙箱快照超出文件数量或 4 MiB 限制')
    return { root, mount: await realpath(mount) }
  } catch (error) { await rm(root, { recursive: true, force: true }); throw error }
}

/** Docker 参数独立生成，模型只能指定容器中的程序与参数，不能覆盖隔离设置。 */
export function sandboxArgs(endpoint: string, name: string, mount: string, command: string, args: string[]): string[] {
  if (!/^(unix:\/\/|npipe:\/\/)/.test(endpoint) || /[\r\n,]/.test(mount)) throw new ToolError('EXECUTION_FAILED', '仅支持本机 Docker 和合法挂载路径')
  return ['--host', endpoint, 'run', '--name', name, '--rm', '--pull', 'never',
    '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--pids-limit', '128', '--memory', '256m', '--memory-swap', '256m', '--cpus', '1',
    '--user', '65534:65534', '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=32m',
    '--mount', 'type=bind,source=' + mount + ',target=/workspace,readonly',
    '--workdir', '/workspace', '--entrypoint=' + command, sandboxImage, ...args]
}

/** 无 Docker、远程 Docker、镜像缺失或运行失败时绝不回退到宿主机执行。 */
export async function runSandboxCommand(workspace: Workspace, command: string, args: string[], timeoutMs: number, signal?: AbortSignal, runner = runCommand) {
  const context = await runner('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], workspace.root, 5000, signal)
    .catch(() => { signal?.throwIfAborted(); throw new ToolError('EXECUTION_FAILED', 'Docker 不可用，请先安装并启动本地 Docker') })
  signal?.throwIfAborted()
  const endpoint = context.stdout.trim()
  if (context.exitCode !== 0 || !/^(unix:\/\/|npipe:\/\/)/.test(endpoint)) throw new ToolError('EXECUTION_FAILED', '沙箱只允许本地 Docker 上下文')
  const snapshot = await createSandboxSnapshot(workspace, signal)
  const name = 'mini-agent-' + randomUUID()
  try {
    const result = await runner('docker', sandboxArgs(endpoint, name, snapshot.mount, command, args), workspace.root, timeoutMs, signal)
    return { ...result, sandbox: 'docker', image: sandboxImage }
  } finally {
    // 超时或取消时也尝试删除指定的随机容器名；绝不删除其他容器。
    let cleanupFailed = false
    try {
      const cleanup = await runner('docker', ['--host', endpoint, 'rm', '-f', name], workspace.root, 5000)
      cleanupFailed = cleanup.exitCode !== 0 && !cleanup.stderr.includes('No such container')
    } catch { cleanupFailed = true }
    await rm(snapshot.root, { recursive: true, force: true })
    if (cleanupFailed) throw new ToolError('EXECUTION_FAILED', '无法确认 Docker 容器清理，请检查：' + name)
  }
}
