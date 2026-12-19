import type { TaskStream } from '@workspace/shared/resources'
import type { RuntimeStatus } from '@workspace/shared/shell'
import type { UtilityProcess } from 'electron'
import type { RuntimeProbeStorage } from '../../storage/runtime-probe-checkpoints.ts'
import type { PiOperation, PiResponse, PiRun } from './runtime-protocol.ts'
import { createRuntimeHostApi } from './runtime-process-host-api.ts'
import { wireRuntimeEvents } from './runtime-process-host-events.ts'
import { createRuntimeHostState } from './runtime-process-host-state.ts'

export interface RuntimeHost {
  releasePiAgent: (sessionId: string) => void
  runPi: (run: PiRun, handle: (operation: PiOperation) => Promise<PiResponse>, signal: AbortSignal) => Promise<void>
  taskStream: (taskId: string, version: number, attempt: number, childId?: string) => TaskStream
  onTaskStream: (listener: (taskId: string) => void) => () => void
  status: () => RuntimeStatus
  probe: () => void
  stop: () => Promise<void>
  forceStop: () => Promise<void>
  process: UtilityProcess
}

/** Fork one private Runtime and acknowledge checkpoints only after main's validated commit queue. */
export const startRuntime = (entry: string, storage: RuntimeProbeStorage, changed: (status: RuntimeStatus) => void): RuntimeHost => {
  const state = createRuntimeHostState(entry, storage, changed)
  wireRuntimeEvents(state)
  return createRuntimeHostApi(state)
}
