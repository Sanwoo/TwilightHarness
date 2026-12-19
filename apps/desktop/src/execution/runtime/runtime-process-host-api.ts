/**
 * Module: execution/runtime/runtime-process-host-api
 * Responsibility: public RuntimeHost operations over one private utility process.
 * Boundary: publish only exact task stream identities and validated Runtime status.
 */
import type { TaskStream } from '@workspace/shared/resources'
import type { RuntimeStatus } from '@workspace/shared/shell'
import { canAdmitPiRun } from '../agent/pi-policy.ts'
import type { PiOperation, PiResponse, PiRun } from './runtime-protocol.ts'
import { sendRuntimeCommand, updateRuntimeStatus, type RuntimeHostState } from './runtime-process-host-state.ts'
import type { RuntimeHost } from './runtime-process-host.ts'

/** Build the public RuntimeHost facade bound to one created utility process state. */
export const createRuntimeHostApi = (state: RuntimeHostState): RuntimeHost => ({
  process: state.child,
  releasePiAgent: (sessionId): void => sendRuntimeCommand(state, { type: 'pi-release', sessionId }),
  /** Send a single finite run to the private utility; cancellation never discards main's accepted writes. */
  runPi: (run, handle, signal): Promise<void> => runRuntimePi(state, run, handle, signal),
  /** Return only the exact actor attempt; callers must authorize its complete parent address. */
  taskStream: (taskId, version, attempt, childId): TaskStream => runtimeTaskStream(state, taskId, version, attempt, childId),
  /** Subscribe to transient changes without distributing text or credentials. */
  onTaskStream: (listener): (() => void) => {
    state.streamListeners.add(listener)
    return (): void => {
      state.streamListeners.delete(listener)
    }
  },
  /** Return the last validated status. */
  status: (): RuntimeStatus => state.status,
  /** Admit a fixed probe only before shutdown and while Runtime is ready. */
  probe: (): void => probeRuntime(state),
  /** Await Runtime's final acknowledgement and exit, then drain accepted main writes. */
  stop: (): Promise<void> => stopRuntime(state),
  /** Terminate only after an explicit force-exit decision; retain the last saved checkpoint. */
  forceStop: async (): Promise<void> => forceStopRuntime(state),
})

const runRuntimePi = (state: RuntimeHostState, run: PiRun, handle: (operation: PiOperation) => Promise<PiResponse>, signal: AbortSignal): Promise<void> =>
  new Promise<void>((resolve, reject): void => {
    if (
      !canAdmitPiRun(
        [...state.runs.values()].map((active): PiRun => active.run),
        run,
      ) ||
      state.closing ||
      state.exited ||
      signal.aborted
    ) {
      reject(new Error('Pi Runtime unavailable'))
      return
    }
    const cancel = (): void => sendRuntimeCommand(state, { type: 'pi-cancel', runId: run.runId })
    state.runs.set(run.runId, {
      run,
      handle,
      resolve,
      reject,
      lastId: 0,
      stream: null,
      cleanup: (): void => {
        signal.removeEventListener('abort', cancel)
      },
    })
    signal.addEventListener('abort', cancel, { once: true })
    if (state.spawned) sendRuntimeCommand(state, { type: 'pi-run', run })
    else state.child.once('spawn', (): void => sendRuntimeCommand(state, { type: 'pi-run', run }))
  })

const runtimeTaskStream = (state: RuntimeHostState, taskId: string, version: number, attempt: number, childId?: string): TaskStream => {
  const active = [...state.runs.values()].find(({ run }): boolean => run.childId === childId && run.taskId === taskId && run.version === version && run.attempt === attempt)
  return active?.stream ?? null
}

const probeRuntime = (state: RuntimeHostState): void => {
  if (state.closing || state.status.phase !== 'ready') throw new Error('Runtime is not ready')
  if (state.status.probeRunning) return
  updateRuntimeStatus(state, { ...state.status, probeRunning: true })
  sendRuntimeCommand(state, { type: 'probe' })
}

const stopRuntime = (state: RuntimeHostState): Promise<void> => {
  if (state.stopping) return state.stopping
  if (state.exited)
    return Promise.all(state.commits).then(async (): Promise<void> => {
      if (state.forced) return
      if (!state.stopped) throw new Error('Runtime exited without a final checkpoint')
      await state.storage.drain()
    })
  state.closing = true
  const completion = new Promise<void>((resolve, reject): void => {
    /** Remove the bounded waiter regardless of success or failure. */
    const finish = (error?: Error): void => {
      clearTimeout(timeout)
      state.child.removeListener('exit', onExit)
      state.rejectStop = undefined
      if (error) reject(error)
      else resolve()
    }
    /** Verify that process exit followed the saved final checkpoint. */
    const onExit = (): void => {
      finish(state.stopped ? undefined : new Error('Runtime exited before checkpoint confirmation'))
    }
    const timeout = setTimeout((): void => {
      finish(new Error('等待 Runtime 检查点超时。'))
    }, 5000)
    state.rejectStop = (error: Error): void => {
      finish(error)
    }
    state.child.once('exit', onExit)
    if (state.spawned) sendRuntimeCommand(state, { type: 'shutdown' })
  })
  state.stopping = completion
    .then(async (): Promise<void> => {
      await Promise.all(state.commits)
      await state.storage.drain()
    })
    .finally((): void => {
      state.stopping = undefined
    })
  return state.stopping
}

const forceStopRuntime = async (state: RuntimeHostState): Promise<void> => {
  state.closing = true
  state.forced = true
  if (state.exited) {
    await Promise.all(state.commits)
    return
  }
  await new Promise<void>((resolve): void => {
    state.child.once('exit', (): void => {
      resolve()
    })
    state.child.kill()
  })
  await Promise.all(state.commits)
}
