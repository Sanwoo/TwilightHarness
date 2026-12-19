/**
 * Module: execution/runtime/runtime-process-host-state
 * Responsibility: private Runtime utility process state, status publication and port messaging.
 * Boundary: fork one private utility process; all main commits remain validated and serialized.
 */
import { MessageChannelMain, utilityProcess, type UtilityProcess } from 'electron'
import { initialStatus, type RuntimeStatus } from '@workspace/shared/shell'
import type { TaskStream } from '@workspace/shared/resources'
import type { RuntimeProbeStorage } from '../../storage/runtime-probe-checkpoints.ts'
import { outboundProxyEnvironment } from '../../platform/network/outbound-proxy.ts'
import type { PiOperation, PiResponse, PiRun, RuntimeCommand } from './runtime-protocol.ts'

/** One active Pi run admitted through the private Runtime port. */
export interface ActiveRuntimeRun {
  run: PiRun
  handle: (operation: PiOperation) => Promise<PiResponse>
  resolve: () => void
  reject: (error: Error) => void
  cleanup: () => void
  lastId: number
  stream: TaskStream
}

/** Mutable host state shared by Runtime events, lifecycle and public API operations. */
export interface RuntimeHostState {
  streamListeners: Set<(taskId: string) => void>
  runs: Map<string, ActiveRuntimeRun>
  commits: Set<Promise<void>>
  control: MessageChannelMain
  heartbeat: ReturnType<typeof setInterval>
  status: RuntimeStatus
  exited: boolean
  spawned: boolean
  stopped: boolean
  forced: boolean
  closing: boolean
  stopping: Promise<void> | undefined
  rejectStop: ((error: Error) => void) | undefined
  lastCommitId: number
  child: UtilityProcess
  storage: RuntimeProbeStorage
  changed: (status: RuntimeStatus) => void
}

/** Create host state, fork the utility process and start the private control heartbeat. */
export const createRuntimeHostState = (entry: string, storage: RuntimeProbeStorage, changed: (status: RuntimeStatus) => void): RuntimeHostState => {
  const control = new MessageChannelMain()
  control.port1.start()
  const heartbeat = setInterval((): void => control.port1.postMessage('alive'), 1000)
  const runtimeEnv: Record<string, string> = outboundProxyEnvironment()
  for (const key of ['PATH', 'LANG', 'TMPDIR', 'SystemRoot']) {
    const value = process.env[key]
    if (value !== undefined) runtimeEnv[key] = value
  }
  const child = utilityProcess.fork(entry, [], { serviceName: 'Twilight Harness Runtime', stdio: 'inherit', env: runtimeEnv })
  return {
    streamListeners: new Set(),
    runs: new Map(),
    commits: new Set(),
    control,
    heartbeat,
    status: initialStatus(),
    exited: false,
    spawned: false,
    stopped: false,
    forced: false,
    closing: false,
    stopping: undefined,
    rejectStop: undefined,
    lastCommitId: 0,
    child,
    storage,
    changed,
  }
}

/** Replace and publish the validated status. */
export const updateRuntimeStatus = (state: RuntimeHostState, next: RuntimeStatus): void => {
  state.status = next
  state.changed(next)
}

/** Send only the private command union to a live utility. */
export const sendRuntimeCommand = (state: RuntimeHostState, command: RuntimeCommand): void => {
  if (!state.exited) state.child.postMessage(command)
}

/** Publish only a task identity; each window must reauthorize the corresponding bounded read. */
export const notifyRuntimeStream = (state: RuntimeHostState, taskId: string): void => {
  for (const listener of state.streamListeners) listener(taskId)
}
