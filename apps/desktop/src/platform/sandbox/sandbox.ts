import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, realpath, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { workerResources } from '../../app/packaged-resources.ts'
import { unpackedPath } from '../../storage/asar-path.ts'

import { grantArgs, LAUNCHER_BIN, LAUNCHER_FAILURE_EXIT, launcherPath } from '@deepseek-ai/node-addon-system/landlock-run'
import type { ProcessLaunch, ProcessPolicy, ProcessResult, SandboxSupport, ShellName } from '@workspace/shared/capabilities'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'

const execute = promisify(execFile)
export const systemPath = (): string => (process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32') : '/usr/bin:/bin:/usr/sbin:/sbin')
export const executablePath = async (name: string, path = systemPath()): Promise<string> => {
  if (!isAbsolute(name) && /[/\\]/u.test(name)) throw new ToolExecutionError('PROCESS_INVALID_EXECUTABLE', 'Use an absolute executable or a name from the controlled PATH')
  const candidates = isAbsolute(name) ? [name] : path.split(delimiter).flatMap((root) => (process.platform === 'win32' && !/\.exe$/iu.test(name) ? [join(root, `${name}.exe`)] : [join(root, name)]))
  for (const candidate of candidates) {
    if (
      await access(candidate, process.platform === 'win32' ? constants.F_OK : constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return realpath(candidate)
  }
  throw new ToolExecutionError('PROCESS_EXECUTABLE_MISSING', `Executable is unavailable: ${name}`)
}
export const shellExecutable = async (name: ShellName): Promise<string> => {
  if (name === 'bash') return executablePath(process.platform === 'win32' ? join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git/bin/bash.exe') : '/bin/bash')
  const roots =
    process.platform === 'win32'
      ? [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell/7/pwsh.exe')]
      : ['/usr/bin/pwsh', '/usr/local/bin/pwsh', '/opt/homebrew/bin/pwsh', '/opt/microsoft/powershell/7/pwsh']
  for (const path of roots) {
    const found = await executablePath(path).catch(() => undefined)
    if (found) return found
  }
  throw new ToolExecutionError('PROCESS_EXECUTABLE_MISSING', 'PowerShell 7 (pwsh) is not installed')
}
interface Runner {
  runner: ProcessResult['runner']
  enforcement: ProcessResult['enforcement']
  executable: string
}
export interface ConfinedProcess extends Runner {
  args: string[]
  denialSignatures: readonly string[]
  failureSignatures: readonly string[]
  failureExit?: number
}
const bwrapArgs = (policy: ProcessPolicy): string[] => [
  '--ro-bind',
  '/',
  '/',
  '--dev',
  '/dev',
  '--unshare-pid',
  '--proc',
  '/proc',
  '--die-with-parent',
  ...(policy.mode === 'workspace-write' ? ['--tmpfs', '/tmp', ...[policy.workspaceRoot, ...policy.additionalWritableRoots].flatMap((root) => ['--bind', root, root])] : []),
]
const seatbeltArgs = async (policy: ProcessPolicy): Promise<string[]> => {
  const quote = (path: string): string => JSON.stringify(path)
  const roots = policy.mode === 'workspace-write' ? [...new Set(await Promise.all([policy.workspaceRoot, ...policy.additionalWritableRoots, '/tmp', tmpdir()].map((path) => realpath(path))))] : []
  return [
    '-p',
    [
      '(version 1)',
      '(allow default)',
      '(deny file-write*)',
      '(allow file-write* (literal "/dev/null"))',
      ...(roots.length ? [`(allow file-write* ${roots.map((root) => `(subpath ${quote(root)})`).join(' ')})`] : []),
    ].join(' '),
  ]
}
const functionalProbe = async (executable: string, args: string[]): Promise<string | null> => {
  try {
    return (await execute(executable, args, { timeout: 5000, maxBuffer: 8192, env: { PATH: systemPath(), SystemRoot: process.env.SystemRoot }, windowsHide: true })).stdout
  } catch {
    return null
  }
}

/** DSH f3803c9: select sole candidates directly; arbitrate Linux bwrap -> Landlock once. */
export const createSandbox = (): {
  confine: (launch: ProcessLaunch, node: string, control: boolean) => Promise<ConfinedProcess>
  support: () => Promise<SandboxSupport>
} => {
  let selection: Promise<Runner> | undefined
  const select = (): Promise<Runner> =>
    (selection ??= (async (): Promise<Runner> => {
      if (process.platform === 'darwin') return { runner: 'seatbelt', enforcement: 'full', executable: '/usr/bin/sandbox-exec' }
      if (process.platform === 'win32')
        return { runner: 'windows-acl', enforcement: 'partial', executable: unpackedPath(fileURLToPath(new URL(`../../${workerResources.sandboxWindows.file}`, import.meta.url))) }
      if (process.platform === 'linux') {
        const bwrap = await executablePath('bwrap').catch(() => undefined)
        if (bwrap && (await functionalProbe(bwrap, [...bwrapArgs({ mode: 'read-only', workspaceRoot: '/', additionalWritableRoots: [] }), '--', '/bin/true'])) !== null)
          return { runner: 'bwrap', enforcement: 'full', executable: bwrap }
        const launcher = unpackedPath(launcherPath())
        const report = await functionalProbe(launcher, ['--probe'])
        if (report !== null) return { runner: 'landlock', enforcement: report.includes('partially enforced') ? 'partial' : 'full', executable: launcher }
      }
      return { runner: 'unavailable', enforcement: 'none', executable: '' }
    })())
  return {
    confine: async (launch, node, control): Promise<ConfinedProcess> => {
      for (const root of [launch.cwd, launch.policy.workspaceRoot, ...launch.policy.additionalWritableRoots]) {
        if (!isAbsolute(root) || (await realpath(root)) !== resolve(root) || !(await stat(root)).isDirectory())
          throw new ToolExecutionError('SANDBOX_INVALID_ROOT', `Sandbox directories must be existing physical paths: ${root}`)
      }
      if (launch.policy.mode === 'danger-full-access')
        return { runner: 'unrestricted', enforcement: 'none', executable: launch.executable, args: launch.args, denialSignatures: [], failureSignatures: [] }
      const runner = await select()
      const command = [launch.executable, ...launch.args]
      if (runner.runner === 'unavailable') throw new ToolExecutionError('SANDBOX_UNAVAILABLE', 'No usable sandbox runner; restricted execution was refused')
      if (runner.runner === 'seatbelt')
        return { ...runner, args: [...(await seatbeltArgs(launch.policy)), '--', ...command], denialSignatures: ['operation not permitted'], failureSignatures: ['sandbox-exec: '] }
      if (runner.runner === 'bwrap')
        return {
          ...runner,
          args: [...bwrapArgs(launch.policy), ...(control ? ['--preserve-fds', '5'] : []), '--', ...command],
          denialSignatures: ['read-only file system'],
          failureSignatures: ['bwrap: '],
        }
      if (runner.runner === 'landlock')
        return {
          ...runner,
          args: [
            ...grantArgs({
              readOnly: ['/'],
              readWrite: ['/dev/null', ...(launch.policy.mode === 'workspace-write' ? ['/tmp', launch.policy.workspaceRoot, ...launch.policy.additionalWritableRoots] : [])],
            }),
            '--',
            ...command,
          ],
          denialSignatures: ['permission denied'],
          failureSignatures: [`${LAUNCHER_BIN}: `],
          failureExit: LAUNCHER_FAILURE_EXIT,
        }
      if (launch.policy.mode === 'workspace-write' && launch.policy.additionalWritableRoots.length)
        throw new ToolExecutionError('SANDBOX_UNSUPPORTED_POLICY', 'Windows ACL does not support additional writable directories')
      return {
        ...runner,
        executable: node,
        args: [runner.executable, '--workspace', launch.policy.workspaceRoot, '--temp', tmpdir(), '--mode', launch.policy.mode, '--', ...command],
        denialSignatures: ['access is denied', 'access to the path', 'permission denied', 'operation not permitted'],
        failureSignatures: ['windows-acl-run: '],
        failureExit: 127,
      }
    },
    support: async (): Promise<SandboxSupport> => {
      const runner = await select()
      const missing: string[] = []
      if (runner.runner === 'unavailable') missing.push(process.platform === 'linux' ? 'bubblewrap 不可用；Landlock launcher 或内核支持不可用' : '此平台没有受支持的 sandbox runner')
      else if (
        !(await access(runner.executable).then(
          () => true,
          () => false,
        ))
      )
        missing.push(`缺少 ${runner.runner} runner`)
      const bash = await shellExecutable('bash').then(
        () => true,
        () => false,
      )
      const pwsh = await shellExecutable('pwsh').then(
        () => true,
        () => false,
      )
      const pty = await (async (): Promise<boolean> => {
        const root = unpackedPath(dirname(createRequire(import.meta.url).resolve('node-pty/package.json')))
        const target = join(root, 'prebuilds', `${process.platform}-${process.arch}`)
        await access(join(target, process.platform === 'win32' ? 'conpty.node' : 'pty.node'))
        if (process.platform === 'darwin') await access(join(target, 'spawn-helper'), constants.X_OK)
        return true
      })().catch(() => false)
      if (!bash) missing.push('bash 未安装')
      if (!pwsh) missing.push('PowerShell 7 (pwsh) 未安装')
      if (!pty) missing.push('node-pty 原生资源不可用')
      return {
        platform: process.platform,
        arch: process.arch,
        runner: runner.runner,
        enforcement: runner.enforcement,
        available: runner.runner !== 'unavailable' && !missing.some((text) => text.includes('runner')),
        missing,
        shells: { bash, pwsh, pty },
        boundary:
          '受限模式约束文件写入；full 仅指所承诺的文件效果。Host 文件（包括应用私有存储）可能可读；不提供网络或容器隔离。workspace-write 的 Seatbelt 另允许 /tmp 和用户临时目录，Landlock 允许 Host /tmp；Windows ACL 与旧 Landlock ABI 为 partial。POSIX 清理覆盖进程组与已观察后代，无法保证发现未观察到的逃逸后代。danger-full-access 无沙箱，仍遵守调用审批策略。',
      }
    },
  }
}
