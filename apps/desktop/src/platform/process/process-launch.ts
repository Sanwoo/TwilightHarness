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
  env: Record<string, string>
}

const assertHostCapacity = (context: ProcessHostContext): void => {
  if (context.state.closing || context.active.size + context.starts.size >= 32) throw new ToolExecutionError('PROCESS_HOST_UNAVAILABLE', 'Process host is closed or at capacity')
}

const assertHostOpen = (context: ProcessHostContext): void => {
  if (context.state.closing) throw new ToolExecutionError('PROCESS_HOST_UNAVAILABLE', 'Process host is closing')
}

interface ResolvedLaunch {
  paths: RuntimePaths
  path: string
  confined: ConfinedProcess
}

const resolveLaunch = async (context: ProcessHostContext, launch: ProcessLaunch, rpc: ProcessRpc | undefined, signal: AbortSignal, node: boolean): Promise<ResolvedLaunch> => {
  const paths = await waitWithAbort(context.runtime.resolve(), signal)
  if (node) launch.executable = paths.node
  const path = [dirname(paths.node), dirname(paths.python), systemPath()].join(delimiter)
  launch.executable = await executablePath(launch.executable, path)
  const confined = await context.sandbox.confine(launch, paths.node, !!rpc)
  return { paths, path, confined }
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

const buildProcessEnvironment = (paths: RuntimePaths, directory: string, path: string, rpc: ProcessRpc | undefined): Record<string, string> => {
  return Object.fromEntries(
    Object.entries({ ...runtimeEnvironment(paths, directory), PATH: path, LANG: 'en_US.UTF-8', LC_ALL: 'C', ...(rpc ? { TWILIGHT_PROCESS_CONTROL: 'pipe' } : {}) }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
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
  assertHostCapacity(context)
  signal.throwIfAborted()
  const resolved = await resolveLaunch(context, launch, rpc, signal, node)
  signal.throwIfAborted()
  guard?.()
  assertHostOpen(context)
  const directory = await createProcessDirectory(context, signal, guard)
  const env = buildProcessEnvironment(resolved.paths, directory, resolved.path, rpc)
  return { launch, paths: resolved.paths, confined: resolved.confined, directory, env }
}
