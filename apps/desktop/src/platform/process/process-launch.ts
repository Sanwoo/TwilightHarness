/**
 * Module: platform/process/process-launch
 * Responsibility: validate process launch admission, resolve runtime/sandbox targets, prepare private directories and environments.
 * Boundary: uses host admission capacity/closing state and owns only pre-spawn preparation resources.
 */
import { ProcessLaunchSchema, type ProcessLaunch } from '@workspace/shared/capabilities'
import { parseDto, waitWithAbort } from '@workspace/shared/common'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { runtimeEnvironment } from '../primary-runtime/runtime-commands.ts'
import type { RuntimePaths } from '../primary-runtime/runtime-definition.ts'
import { executablePath, systemPath, type ConfinedProcess } from '../sandbox/sandbox.ts'
import type { ProcessHostContext, ProcessRpc } from './process-host.ts'

/** Validated launch, sandbox confinement and private directory/environment inputs ready for spawn. */
export interface PreparedProcessLaunch {
  launch: ProcessLaunch
  paths: RuntimePaths
  confined: ConfinedProcess
  directory: string
  tempDirectory: string
  env: Record<string, string>
}

/** srt-win children have no console/TTY and receive no stdin; fail closed instead of silently degrading interactive processes. */
export const assertProcessInputSupported = (launch: Pick<ProcessLaunch, 'pty' | 'input' | 'policy'>, platform: NodeJS.Platform = process.platform): void => {
  if (platform !== 'win32' || launch.policy.mode === 'danger-full-access') return
  if (launch.pty)
    throw new ToolExecutionError(
      'PROCESS_UNSUPPORTED_MODE',
      'Windows sandbox does not support PTY processes because srt-win provides no console or stdin forwarding; use a non-PTY command or danger-full-access',
    )
  if (launch.input) throw new ToolExecutionError('PROCESS_UNSUPPORTED_MODE', 'Windows sandbox does not forward stdin to restricted processes; remove input or use danger-full-access')
}

const assertHostCapacity = (context: ProcessHostContext): void => {
  if (context.state.closing || context.active.size + context.starts.size >= 32) throw new ToolExecutionError('PROCESS_HOST_UNAVAILABLE', 'Process host is closed or at capacity')
}

const assertHostOpen = (context: ProcessHostContext): void => {
  if (context.state.closing) throw new ToolExecutionError('PROCESS_HOST_UNAVAILABLE', 'Process host is closing')
}

const createProcessDirectory = async (context: ProcessHostContext, signal: AbortSignal, guard: (() => void) | undefined): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-process-'))
  try {
    await mkdir(join(directory, 'config'))
    signal.throwIfAborted()
    guard?.()
    assertHostOpen(context)
  } catch (error: unknown) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
  return directory
}

const createProcessTempDirectory = async (context: ProcessHostContext, launch: ProcessLaunch, directory: string): Promise<string> => {
  if (launch.policy.mode !== 'workspace-write') {
    const temp = join(directory, 'tmp')
    await mkdir(temp, { mode: 0o700 })
    return temp
  }
  // Shared per-domain root anchors each isolated process subdirectory. POSIX adds only this subdirectory
  // through the worker's per-exec customConfig; Windows srt-win has no per-exec allowWrite, so its session
  // allowWrite keeps the shared root and same-domain processes share that writable temporary root.
  const root = await context.sandbox.tempRoot(launch.policy)
  const temp = await mkdtemp(join(root, 'tmp-'))
  await mkdir(join(temp, 'config'), { recursive: true, mode: 0o700 })
  return temp
}

const WINDOWS_SANDBOX_ENV_EXCLUDED = new Set([
  'PATH',
  'PATHEXT',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'TEMP',
  'TMP',
  'TMPDIR',
  'XDG_CACHE_HOME',
  'PNPM_HOME',
  'NPM_CONFIG_STORE_DIR',
  'NPM_CONFIG_CACHE',
])

/** srt-win builds the child environment from its sandbox profile; forward only non-path controlled variables explicitly. */
const windowsSandboxEnvironment = (env: Record<string, string>): Record<string, string> | undefined => {
  if (process.platform !== 'win32') return undefined
  const overlay = Object.fromEntries(Object.entries(env).filter(([name]) => !WINDOWS_SANDBOX_ENV_EXCLUDED.has(name.toUpperCase())))
  return Object.keys(overlay).length ? overlay : undefined
}

const buildProcessEnvironment = (
  paths: RuntimePaths,
  directory: string,
  path: string,
  rpc: ProcessRpc | undefined,
  tempDirectory: string,
  writableHome: boolean,
  pty: boolean,
): Record<string, string> => {
  // POSIX sandbox children receive these HOME/TEMP/TMP paths and the workspace-write temp is allow-listed per exec.
  // Windows srt-win children start from the shared srt-sandbox account profile/temp; only explicit env overlay values
  // and srt-managed PATH/PATHEXT/proxy variables reach them.
  const envRoot = writableHome ? tempDirectory : directory
  return Object.fromEntries(
    Object.entries({
      ...runtimeEnvironment(paths, envRoot),
      PATH: path,
      LANG: 'en_US.UTF-8',
      LC_ALL: 'C',
      TMPDIR: tempDirectory,
      TMP: tempDirectory,
      TEMP: tempDirectory,
      ...(pty ? { TERM: 'xterm-256color' } : {}),
      ...(rpc ? { TWILIGHT_PROCESS_CONTROL: 'pipe' } : {}),
    }).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
}

/** Prepare a clone launch, enforce host admission and spawn prerequisites, then return spawn inputs. */
export const prepareProcessLaunch = async (
  context: ProcessHostContext,
  input: ProcessLaunch,
  rpc: ProcessRpc | undefined,
  signal: AbortSignal,
  guard: (() => void) | undefined,
  node: boolean,
): Promise<PreparedProcessLaunch> => {
  const launch = structuredClone(parseDto(ProcessLaunchSchema, input))
  assertProcessInputSupported(launch)
  assertHostCapacity(context)
  signal.throwIfAborted()
  const paths = await waitWithAbort(context.runtime.resolve(), signal)
  if (node) launch.executable = paths.node
  // The bundled runtime lives inside the Profile directory; re-allow reading its digest root
  // while the rest of the Profile (models, credentials, sessions) stays denied.
  const runtimeRoot = dirname(dirname(dirname(dirname(paths.node))))
  launch.policy = { ...launch.policy, readAllowPaths: [runtimeRoot] }
  const path = [dirname(paths.node), dirname(paths.python), systemPath()].join(delimiter)
  launch.executable = await executablePath(launch.executable, path)
  signal.throwIfAborted()
  guard?.()
  assertHostOpen(context)
  const directory = await createProcessDirectory(context, signal, guard)
  let tempDirectory: string | undefined
  let confined: ConfinedProcess | undefined
  try {
    tempDirectory = await createProcessTempDirectory(context, launch, directory)
    signal.throwIfAborted()
    guard?.()
    assertHostOpen(context)
    const env = buildProcessEnvironment(paths, directory, path, rpc, tempDirectory, launch.policy.mode === 'workspace-write', launch.pty)
    confined = await context.sandbox.confine(launch, paths.node, !!rpc, { privateTempDir: tempDirectory, path, env: windowsSandboxEnvironment(env) })
    signal.throwIfAborted()
    guard?.()
    assertHostOpen(context)
    return { launch, paths, confined, directory, tempDirectory, env }
  } catch (error: unknown) {
    if (confined?.release) await confined.release().catch(() => {})
    if (tempDirectory) await rm(tempDirectory, { recursive: true, force: true }).catch(() => {})
    await rm(directory, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}
