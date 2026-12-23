import { spawn } from 'node:child_process'
import { ToolError } from '../errors.ts'

/** 仅继承启动程序所需的少量环境变量，不直接传递模型 API Key。 */
function commandEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'LANG', 'LC_ALL', 'TMPDIR', 'TMP', 'TEMP']) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  return env
}

export async function runCommand(command: string, args: string[], cwd: string, timeoutMs: number, signal?: AbortSignal) {
  signal?.throwIfAborted()
  return new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; truncated: boolean; timedOut: boolean }>((resolve, reject) => {
    // 不经过 shell，参数按数组传递。程序本身仍具有当前用户权限。
    const child = spawn(command, args, { cwd, shell: false, env: commandEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const limit = 1000
    let stdout: Buffer = Buffer.alloc(0), stderr: Buffer = Buffer.alloc(0)
    let truncated = false, timedOut = false
    const append = (previous: Buffer, chunk: Buffer): Buffer => {
      const available = limit - previous.length
      if (chunk.length > available) truncated = true
      return Buffer.concat([previous, chunk.subarray(0, available)])
    }
    const abort = () => {
      child.kill('SIGKILL')
      // 后代进程可能仍持有管道，取消时不再等待这些管道。
      child.stdout.destroy()
      child.stderr.destroy()
    }
    const timer = setTimeout(() => { timedOut = true; abort() }, timeoutMs)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort) }
    child.stdout.on('data', (chunk: Buffer) => { stdout = append(stdout, chunk) })
    child.stderr.on('data', (chunk: Buffer) => { stderr = append(stderr, chunk) })
    child.once('error', () => { cleanup(); reject(new ToolError('EXECUTION_FAILED', '无法启动命令，请检查可执行文件')) })
    child.once('close', (exitCode, exitSignal) => {
      cleanup()
      resolve({ exitCode, signal: exitSignal, stdout: stdout.toString('utf8'), stderr: stderr.toString('utf8'), truncated, timedOut })
    })
  })
}
