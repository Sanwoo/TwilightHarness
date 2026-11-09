import type { PiRun } from '../runtime/runtime-protocol.ts'

export const piLimits = { corrections: 2, contextBytes: 16000000 } as const

/** Main owns capacity; both processes reject only duplicate actors or overlapping generations of that actor. */
export const canAdmitPiRun = (active: Iterable<PiRun>, next: PiRun): boolean => ![...active].some((run) => run.runId === next.runId || (run.taskId === next.taskId && run.childId === next.childId))
