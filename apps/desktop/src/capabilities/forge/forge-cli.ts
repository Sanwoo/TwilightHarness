import type { ForgeFailure } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { delimiter } from 'node:path'
import { Type } from 'typebox'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import { executablePath, systemPath } from '../../platform/sandbox/sandbox.ts'

export class ForgeError extends Error {
  readonly failure: ForgeFailure
  constructor(code: ForgeFailure['code'], message: string) {
    super(message)
    this.failure = { code, message }
  }
}
export const forgeFailure = (error: unknown): ForgeFailure => (error instanceof ForgeError ? error.failure : { code: 'unavailable', message: 'Forge 请求未完成，请刷新后重试。' })
const OutputSchema = Type.Object(
  { code: Type.Union([Type.Integer(), Type.Null()]), stdout: Type.String({ maxLength: 90000 }), stderr: Type.String({ maxLength: 90000 }), error: Type.String({ maxLength: 100 }) },
  { additionalProperties: false },
)
export type ForgeRunner = (command: 'git' | 'gh', args: string[], cwd: string, signal: AbortSignal, guard?: () => void) => Promise<{ code: number; stdout: Buffer; stderr: string }>

/** Fixed host CLI calls retain process host ownership; no shell or inherited token/injection environment reaches gh. */
export const createForgeRunner =
  (host: ProcessHost, commands: { git?: string; gh?: string } = {}): ForgeRunner =>
  async (command, args, cwd, signal, guard) => {
    const path = [process.env.PATH ?? '', systemPath(), '/opt/homebrew/bin', '/usr/local/bin'].join(delimiter)
    const executable = await executablePath(commands[command] ?? command, path).catch(() => {
      throw new ForgeError('cli-missing', `宿主 ${command} CLI 未安装或不可用。`)
    })
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key, value]) => value !== undefined && !/KEY|PASSWORD|SECRET|TOKEN|^TWILIGHT_|^DSH_|^GIT_|^GH_|^GITHUB_|^NODE_|^ELECTRON_|^PYTHON|^LD_|^DYLD_|^BASH_ENV$|^ENV$/i.test(key),
      ),
    )
    Object.assign(env, {
      PATH: path,
      ...(process.env.GH_CONFIG_DIR ? { GH_CONFIG_DIR: process.env.GH_CONFIG_DIR } : {}),
      GH_PROMPT_DISABLED: '1',
      GH_NO_UPDATE_NOTIFIER: '1',
      GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
      GH_PAGER: '',
      GIT_PAGER: '',
      GIT_TERMINAL_PROMPT: '0',
      GIT_NO_LAZY_FETCH: '1',
      GIT_OPTIONAL_LOCKS: '0',
      NO_COLOR: '1',
      CLICOLOR: '0',
      LC_ALL: 'C',
    })
    const program = `import { spawnSync } from 'node:child_process';
const result = spawnSync(${JSON.stringify(executable)}, ${JSON.stringify(args)}, { env: ${JSON.stringify(env)}, maxBuffer: 65536, timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
const stdout = result.stdout ?? Buffer.alloc(0), stderr = result.stderr ?? Buffer.alloc(0);
const error = result.error?.code ?? (stdout.length + stderr.length > 65536 ? 'ENOBUFS' : '');
process.stdout.write(JSON.stringify({ code: result.status, stdout: error ? '' : stdout.toString('base64'), stderr: error ? '' : stderr.toString('base64'), error }));`
    const managed = await host.start(
      {
        executable: 'node',
        args: ['--input-type=module', '--eval', program],
        cwd,
        policy: { mode: 'danger-full-access', workspaceRoot: cwd, additionalWritableRoots: [] },
        timeoutMs: 25000,
        pty: false,
      },
      signal,
      undefined,
      guard,
    )
    try {
      const result = await managed.result
      signal.throwIfAborted()
      guard?.()
      if (result.truncated) throw new ForgeError('too-large', 'CLI 输出超过 64 KiB 上限。')
      if (result.status !== 'completed') throw new ForgeError('unavailable', 'Forge 执行宿主未完成请求；远端结果未知。')
      const output = parseDto(OutputSchema, JSON.parse(result.stdout))
      if (output.error === 'ENOBUFS') throw new ForgeError('too-large', 'CLI 输出超过 64 KiB 上限。')
      if (output.error === 'ETIMEDOUT') throw new ForgeError('unavailable', 'Forge 请求超时；远端结果未知，请刷新。')
      if (output.error || output.code === null) throw new ForgeError('cli-missing', `宿主 ${command} CLI 无法启动。`)
      return { code: output.code, stdout: Buffer.from(output.stdout, 'base64'), stderr: Buffer.from(output.stderr, 'base64').toString('utf8') }
    } finally {
      await managed.release()
    }
  }

/** Use diagnostics only for classification; never publish CLI output that may contain credentials. */
export const ghFailure = (output: { stdout: Buffer; stderr: string }): ForgeError => {
  const diagnostic = output.stderr + output.stdout.toString('utf8')
  if (/rate.limit|RATE_LIMITED|HTTP 429|secondary rate/i.test(diagnostic)) return new ForgeError('rate-limited', 'GitHub 请求已限流，请稍后显式刷新。')
  if (/gh auth login|authentication|unauthenticated|bad credentials|HTTP 401|not logged/i.test(diagnostic)) return new ForgeError('unauthenticated', 'gh 登录已失效，请在宿主终端检查登录后刷新。')
  if (/HTTP 409/i.test(diagnostic)) return new ForgeError('stale', 'PR head 已变化，未按旧 head 合并；请检查刷新后的 PR。')
  if (/HTTP 404|NOT_FOUND/i.test(diagnostic)) return new ForgeError('not-found', 'PR 或固定提交文件不存在，或当前账号无权读取。')
  if (/too_large|HTTP 413/i.test(diagnostic)) return new ForgeError('too-large', 'GitHub 无法返回此大小的内容。')
  return new ForgeError('unavailable', 'GitHub 请求被拒绝或响应不完整，请刷新确认实际状态。')
}
