/**
 * Module: platform/sandbox/sandbox-windows
 * Responsibility: classify Windows srt setup state and run elevated install/uninstall off the Electron main thread.
 * Boundary: main-side status/install orchestration only; provisioned paths and errors stay out of IPC DTOs.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { WindowsSeclogonState, WindowsWfpStatus } from '@anthropic-ai/sandbox-runtime'
import type { WindowsSandboxSetupStatus } from '@workspace/shared/capabilities'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { unpackedPath } from '../../storage/asar-path.ts'
import { createWindowsSetupLifecycle, type WindowsSetupControl, type WindowsSetupShutdownOutcome } from './windows-setup-lifecycle.ts'

const WINDOWS_STATUS_FAILED_MESSAGE = 'Windows 沙箱状态检查失败，请查看诊断日志'
const WINDOWS_INSTALL_FAILED_MESSAGE = 'Windows 沙箱安装失败，请查看诊断日志'
const WINDOWS_UNINSTALL_FAILED_MESSAGE = 'Windows 沙箱卸载失败，请查看诊断日志'
const WINDOWS_SETUP_SHUTDOWN_TIMEOUT_MS = 5000
const WINDOWS_SETUP_KILL_GRACE_MS = 1000
const WINDOWS_SETUP_KILL_TIMEOUT_MS = 1000
const WINDOWS_NOT_REQUIRED: WindowsSandboxSetupStatus = { required: false, installed: true, versionMatches: true, message: '当前平台不需要 Windows 沙箱安装', operationResult: 'success' }
const windowsSetupLifecycle = createWindowsSetupLifecycle()
let lastKnownWindowsStatus: WindowsSandboxSetupStatus | undefined
let statusProbeSequence = 0

/** Machine-readable inputs from one srt-win status probe; kept separate so state classification stays pure. */
export interface WindowsSandboxProbeStatus {
  provisioned: boolean
  credPresent: boolean
  markerVersion?: number | undefined
  setupVersion?: number | undefined
  seclogon?: WindowsSeclogonState | undefined
  wfpState: WindowsWfpStatus
  allowLoopback?: boolean | undefined
}

/** Match the srt-win setup state to the IPC DTO, including credential, seclogon and WFP loopback checks. */
export const classifyWindowsSandboxStatus = (probe: WindowsSandboxProbeStatus): WindowsSandboxSetupStatus => {
  const versionMatches = probe.setupVersion === undefined || probe.markerVersion === probe.setupVersion
  const rulesInstalled = probe.wfpState === 'installed' || probe.wfpState === 'cannot-read'
  const loopbackMismatch = probe.wfpState === 'loopback-mismatch' || probe.allowLoopback === true
  const seclogonUnavailable = probe.seclogon === 'disabled' || probe.seclogon === 'missing'
  const installed = probe.provisioned && probe.credPresent && rulesInstalled && !loopbackMismatch && !seclogonUnavailable
  const message = !probe.provisioned
    ? 'Windows 沙箱组件尚未安装'
    : !probe.credPresent
      ? 'Windows 沙箱凭据缺失，需要重新运行安装'
      : loopbackMismatch
        ? 'Windows 网络隔离规则配置不匹配，需要重新运行安装'
        : !rulesInstalled
          ? 'Windows 网络隔离规则未安装'
          : seclogonUnavailable
            ? 'Windows 沙箱依赖的 Secondary Logon (seclogon) 服务不可用，请启用后重新运行安装'
            : !versionMatches
              ? 'Windows 沙箱组件版本不匹配，需要重新运行安装'
              : 'Windows 沙箱组件已安装'
  return { required: true, installed, versionMatches, message }
}

export const srtWinBinary = (): string => {
  const packageJson = createRequire(import.meta.url).resolve('@anthropic-ai/sandbox-runtime/package.json')
  const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'x64' : process.arch
  return unpackedPath(join(dirname(packageJson), 'vendor', 'srt-win', arch, 'srt-win.exe'))
}

const srtModuleUrl = (): string => pathToFileURL(unpackedPath(createRequire(import.meta.url).resolve('@anthropic-ai/sandbox-runtime'))).href

const probeWindowsStatus = async (): Promise<WindowsSandboxSetupStatus> => {
  const { checkWindowsSandboxStatusAsync } = await import('@anthropic-ai/sandbox-runtime')
  const status = await checkWindowsSandboxStatusAsync({ srtWin: { exe: srtWinBinary(), prependArgs: [] } })
  return classifyWindowsSandboxStatus({
    provisioned: status.user.provisioned,
    credPresent: status.user.credPresent,
    markerVersion: status.user.markerVersion,
    setupVersion: status.user.setupVersion,
    seclogon: status.user.seclogon,
    wfpState: status.wfp.state,
    allowLoopback: status.wfp.allowLoopback,
  })
}

/** Query Windows srt setup status as a sanitized IPC DTO without throwing. */
export const getWindowsSandboxSetupStatus = async (): Promise<WindowsSandboxSetupStatus> => {
  if (process.platform !== 'win32') return WINDOWS_NOT_REQUIRED
  const sequence = ++statusProbeSequence
  try {
    const status: WindowsSandboxSetupStatus = { ...(await probeWindowsStatus()), operationResult: 'success' }
    if (sequence === statusProbeSequence) lastKnownWindowsStatus = status
    return status
  } catch (error: unknown) {
    console.warn('Windows sandbox status check failed:', error)
    return { required: true, installed: false, versionMatches: false, message: WINDOWS_STATUS_FAILED_MESSAGE, operationResult: 'failed' }
  }
}

/** Query Windows srt provisioning without throwing (used by support). */
export const windowsSandboxStatus = async (): Promise<{ available: boolean; versionMatches: boolean; message: string }> => {
  if (process.platform !== 'win32') return { available: false, versionMatches: true, message: 'not-applicable' }
  const status = await getWindowsSandboxSetupStatus()
  return {
    available: status.required && status.installed && status.versionMatches,
    versionMatches: status.versionMatches,
    message: status.message,
  }
}

const cancelledDuringQuitStatus = async (operation: 'install' | 'uninstall'): Promise<WindowsSandboxSetupStatus> => {
  const status = lastKnownWindowsStatus ?? (await getWindowsSandboxSetupStatus())
  return {
    ...status,
    message: operation === 'install' ? '应用正在退出，已取消 Windows 沙箱安装' : '应用正在退出，已取消 Windows 沙箱卸载',
    operationResult: 'cancelled',
  }
}

const runTaskkill = (pid: number): Promise<void> =>
  new Promise((resolve): void => {
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
    const killer = spawn(taskkill, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    const timer = setTimeout((): void => {
      killer.kill()
      resolve()
    }, WINDOWS_SETUP_KILL_TIMEOUT_MS)
    const finish = (): void => {
      clearTimeout(timer)
      resolve()
    }
    killer.once('error', finish)
    killer.once('close', finish)
  })

const terminateHelper = async (child: ChildProcess): Promise<boolean> => {
  if (child.exitCode !== null || child.killed) return false
  if (process.platform === 'win32' && child.pid) await runTaskkill(child.pid)
  if (child.exitCode === null && !child.killed) child.kill('SIGKILL')
  return true
}

const WINDOWS_OPERATION_SCRIPT = [
  'const [operation, moduleUrl, exe] = process.argv.slice(1);',
  '(async () => {',
  '  const srt = await import(moduleUrl);',
  '  const srtWin = { exe, prependArgs: [] };',
  "  if (operation === 'install') {",
  '    const result = await srt.installWindowsSandboxAsync({ srtWin, skipProfileGrant: true, allowLoopback: false, force: true });',
  '    process.stdout.write(JSON.stringify({ cancelled: result && result.cancelled === true }));',
  '    return;',
  '  }',
  '  const result = srt.uninstallWindowsSandbox({ srtWin });',
  '  process.stdout.write(JSON.stringify({ cancelled: result && result.cancelled === true }));',
  '})().catch((error) => {',
  '  process.stderr.write(error && error.stack ? error.stack : String(error));',
  '  process.exitCode = 1;',
  '});',
].join('\n')

const readCancelledResult = (stdout: string): { cancelled: boolean } => {
  const value: unknown = JSON.parse(stdout)
  if (typeof value !== 'object' || value === null || typeof (value as { cancelled?: unknown }).cancelled !== 'boolean') throw new Error('Windows sandbox helper returned an invalid result')
  return { cancelled: (value as { cancelled: boolean }).cancelled }
}

const runWindowsSandboxOperation = (operation: 'install' | 'uninstall', control: WindowsSetupControl): Promise<{ cancelled: boolean }> =>
  new Promise((resolve, reject): void => {
    const child = spawn(process.execPath, ['-e', WINDOWS_OPERATION_SCRIPT, operation, srtModuleUrl(), srtWinBinary()], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    control.onCancel((): Promise<boolean> => terminateHelper(child))
    let stdout = ''
    let stderr = ''
    child.stdout?.setEncoding('utf8').on('data', (text: string): void => {
      if (stdout.length < 65536) stdout += text.slice(0, 65536 - stdout.length)
    })
    child.stderr?.setEncoding('utf8').on('data', (text: string): void => {
      if (stderr.length < 16384) stderr += text.slice(0, 16384 - stderr.length)
    })
    child.once('error', (error: Error): void => {
      reject(error)
    })
    child.once('close', (code, signal): void => {
      if (code !== 0) {
        reject(new Error(`Windows sandbox helper exited (${code ?? signal ?? 'unknown'}): ${stderr || stdout}`))
        return
      }
      try {
        resolve(readCancelledResult(stdout))
      } catch (error: unknown) {
        reject(error)
      }
    })
  })

const completeWindowsSandboxSetup = async (result: { cancelled: boolean }, cancelledMessage: string): Promise<WindowsSandboxSetupStatus> => {
  const status = await getWindowsSandboxSetupStatus()
  if (result.cancelled) return { ...status, message: cancelledMessage, operationResult: 'cancelled' }
  return { ...status, operationResult: status.operationResult === 'failed' ? 'failed' : 'success' }
}

const runWindowsSandboxSetup = (operation: 'install' | 'uninstall', failureMessage: string, cancelledMessage: string): Promise<WindowsSandboxSetupStatus> =>
  windowsSetupLifecycle.enqueue(async (control): Promise<WindowsSandboxSetupStatus> => {
    if (control.closing) return await cancelledDuringQuitStatus(operation)
    try {
      const result = await runWindowsSandboxOperation(operation, control)
      return await completeWindowsSandboxSetup(result, cancelledMessage)
    } catch (error: unknown) {
      console.warn(`Windows sandbox ${operation} failed:`, error)
      if (control.closing) return await cancelledDuringQuitStatus(operation)
      const status = await getWindowsSandboxSetupStatus()
      return { ...status, message: failureMessage, operationResult: 'failed' }
    }
  })

/** Wait briefly for an in-flight Windows setup operation, then cancel its helper while the app exits. */
export const shutdownWindowsSandboxSetup = (): Promise<WindowsSetupShutdownOutcome> => windowsSetupLifecycle.shutdown(WINDOWS_SETUP_SHUTDOWN_TIMEOUT_MS, WINDOWS_SETUP_KILL_GRACE_MS)

/** Run the one-time elevated srt Windows install (UAC) off the main thread without profile read grants or loopback access. */
export const installWindowsSandbox = async (): Promise<WindowsSandboxSetupStatus> => {
  if (process.platform !== 'win32') throw new ToolExecutionError('SANDBOX_UNAVAILABLE', 'Windows 沙箱安装仅支持 Windows')
  return runWindowsSandboxSetup('install', WINDOWS_INSTALL_FAILED_MESSAGE, '已取消 Windows 沙箱安装')
}

/** Remove the machine-level srt Windows sandbox account, WFP filters and kept grants off the main thread. */
export const uninstallWindowsSandbox = async (): Promise<WindowsSandboxSetupStatus> => {
  if (process.platform !== 'win32') throw new ToolExecutionError('SANDBOX_UNAVAILABLE', 'Windows 沙箱卸载仅支持 Windows')
  return runWindowsSandboxSetup('uninstall', WINDOWS_UNINSTALL_FAILED_MESSAGE, '已取消 Windows 沙箱卸载')
}
