/**
 * Module: platform/sandbox/sandbox-support
 * Responsibility: probe available sandbox backends/shells, build the session environment and publish the enforced boundary.
 * Boundary: read-only environment probing; no admission, lease or policy mutation.
 */
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { SandboxSupport } from '@workspace/shared/capabilities'
import { unpackedPath } from '../../storage/asar-path.ts'
import { executablePath, sessionSystemPath, shellExecutable, systemPath } from './sandbox-executable.ts'
import { srtWinBinary, windowsSandboxStatus } from './sandbox-windows.ts'

export const denialSignatures = (): readonly string[] => {
  if (process.platform === 'darwin') return ['operation not permitted']
  if (process.platform === 'linux') return ['read-only file system', 'operation not permitted']
  return ['access is denied', 'access to the path', 'permission denied', 'operation not permitted']
}

export const failureSignatures = (): readonly string[] => {
  if (process.platform === 'darwin') return ['sandbox-exec: ']
  if (process.platform === 'linux') return ['bwrap: ', 'socat: ']
  return ['srt-win: ']
}

const hostEnv = (name: string): string | undefined => process.env[name]

/** Environment for the per-domain sandbox session host; Windows keeps the variables srt-win/windowsStateDir need. */
export const sessionEnvironment = (home: string): Record<string, string> => {
  if (process.platform === 'win32') {
    const systemRoot = hostEnv('SystemRoot') ?? 'C:\\Windows'
    const programData = hostEnv('ProgramData') ?? 'C:\\ProgramData'
    return {
      PATH: sessionSystemPath(),
      HOME: home,
      USERPROFILE: home,
      SystemRoot: systemRoot,
      WINDIR: hostEnv('WINDIR') ?? systemRoot,
      SystemDrive: hostEnv('SystemDrive') ?? 'C:',
      ProgramData: programData,
      ProgramFiles: hostEnv('ProgramFiles') ?? 'C:\\Program Files',
      COMSPEC: hostEnv('COMSPEC') ?? join(systemRoot, 'System32', 'cmd.exe'),
      PATHEXT: hostEnv('PATHEXT') ?? '.COM;.EXE;.BAT;.CMD',
      APPDATA: hostEnv('APPDATA') ?? join(home, 'AppData', 'Roaming'),
      LOCALAPPDATA: hostEnv('LOCALAPPDATA') ?? join(home, 'AppData', 'Local'),
      TEMP: tmpdir(),
      TMP: tmpdir(),
    }
  }
  return { PATH: sessionSystemPath(), HOME: home, TMPDIR: tmpdir() }
}

const probeLinuxBwrap = (bwrap: string): Promise<boolean> =>
  new Promise((resolve): void => {
    const child = spawn(bwrap, ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent', '--', '/bin/true'], {
      env: { PATH: systemPath() },
      stdio: 'ignore',
      windowsHide: true,
    })
    const timer = setTimeout((): void => {
      child.kill('SIGKILL')
      resolve(false)
    }, 5000)
    timer.unref?.()
    child.once('error', (): void => {
      clearTimeout(timer)
      resolve(false)
    })
    child.once('exit', (code): void => {
      clearTimeout(timer)
      resolve(code === 0)
    })
  })

const probeDarwin = async (missing: string[]): Promise<boolean> => {
  if (
    await access('/usr/bin/sandbox-exec', constants.X_OK).then(
      () => true,
      () => false,
    )
  )
    return true
  missing.push('macOS sandbox-exec 不可用')
  return false
}

const probeLinux = async (missing: string[]): Promise<boolean> => {
  let ready = true
  for (const [name, label] of [
    ['bwrap', 'bubblewrap (bwrap)'],
    ['socat', 'socat'],
    ['rg', 'ripgrep (rg)'],
  ] as const) {
    if (!(await executablePath(name, sessionSystemPath()).catch(() => undefined))) {
      missing.push(`缺少 Linux 沙箱依赖：${label}`)
      ready = false
    }
  }
  if (!ready) return false
  const bwrap = (await executablePath('bwrap', sessionSystemPath()).catch(() => '')) || 'bwrap'
  if (await probeLinuxBwrap(bwrap)) return true
  missing.push('Linux bwrap 无法创建 user namespace/挂载命名空间（检查 AppArmor/userns 限制）')
  return false
}

const probeWindows = async (missing: string[]): Promise<boolean> => {
  if (
    !(await access(srtWinBinary(), constants.F_OK).then(
      () => true,
      () => false,
    ))
  ) {
    missing.push('缺少 Windows srt-win.exe')
    return false
  }
  const status = await windowsSandboxStatus()
  if (status.available) return true
  missing.push(status.message)
  return false
}

const probePlatform = async (missing: string[]): Promise<boolean> => {
  if (process.platform === 'darwin') return probeDarwin(missing)
  if (process.platform === 'linux') return probeLinux(missing)
  if (process.platform === 'win32') return probeWindows(missing)
  missing.push('此平台不支持 sandbox-runtime')
  return false
}

const probeShells = async (): Promise<SandboxSupport['shells']> => {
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
  return { bash, pwsh, pty }
}

export const sandboxBoundary = [
  '受限模式由 Anthropic sandbox-runtime 强制：POSIX（macOS/Linux）写入仅允许工作区、额外可写根与每进程私有临时目录，通过逐次自定义配置收紧 allowWrite；read-only 零写并封堵 srt 默认可写例外。',
  '读取全盘但拒绝内置敏感路径（Profile、密钥配置、浏览器配置等，非穷尽）；网络默认拒绝，仅允许白名单域名；loopback 默认禁止（Linux 使用独立网络命名空间）。',
  'macOS 为 full；Linux 为 full 但依赖系统 bwrap、socat、ripgrep 与可用 user namespace，缺失时拒绝受限执行，且 bubblewrap 无 preserve-fds 支持，fd 7 控制通道仅 macOS 可用。',
  'Windows srt-win 为 partial 且处于 alpha，需一次性 UAC 安装；不支持逐命令 allowWrite，同域进程共享沙箱临时根写入，受限子进程以 srt-sandbox 账户运行并使用该账户自身的 profile 与临时目录（机器级共享，不采用 process-launch 构造的 HOME/TEMP）。',
  'Windows 沙箱内 Schannel 客户端（PowerShell Invoke-WebRequest、.NET、winget、Schannel Git）不可用；srt-win 0.0.84 子进程无控制台/TTY 且不转发 stdin，受限模式拒绝 PTY 与非空 stdin（显式 danger-full-access 可用交互 PTY），fd 7 转发待真机验证。',
  'MCP stdio、插件 hooks、Browser 与 Native 能力不在 shell/Node 沙箱内。POSIX 清理覆盖进程组与已观察后代，无法保证发现未观察到的逃逸后代。danger-full-access 无沙箱，仍遵守调用审批策略。',
].join('')

export const collectSupport = async (): Promise<SandboxSupport> => {
  const platform = process.platform
  const missing: string[] = []
  const sandboxReady = await probePlatform(missing)
  const shells = await probeShells()
  if (!shells.bash) missing.push('bash 未安装')
  if (!shells.pwsh) missing.push('PowerShell 7 (pwsh) 未安装')
  if (!shells.pty) missing.push('node-pty 原生资源不可用')
  return {
    platform,
    arch: process.arch,
    runner: sandboxReady ? 'sandbox-runtime' : 'unavailable',
    enforcement: sandboxReady ? (platform === 'win32' ? 'partial' : 'full') : 'none',
    available: sandboxReady,
    missing,
    shells,
    boundary: sandboxBoundary,
  }
}
