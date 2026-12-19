// Adapted from DeepSeek Harness f3803c96974ad4a94195fb97e5c637e9c2a3afe3 (MIT); see LICENSE.
/** Public facade for Windows process spawning, job confinement and handle utilities. */
import type { Win32ProcessBindings } from './ffi.ts'
import { spawnInheritedJobProcess as spawnInheritedJobProcessImpl } from './process-job.ts'
import { spawnPipedProcess as spawnPipedProcessImpl } from './process-piped.ts'
import type { RestrictedProcessSpawnOptions as CommonRestrictedProcessSpawnOptions, SpawnedJobProcess, SpawnedPipedProcess } from './process-common.ts'

export { createKillOnCloseJob } from './process-job.ts'
export { drainPipe, waitForProcessExit } from './process-piped.ts'
export type { SpawnedJobProcess, SpawnedPipedProcess } from './process-common.ts'

/** Restricted-token spawn options for the current sandboxed user. */
export type RestrictedProcessSpawnOptions = CommonRestrictedProcessSpawnOptions

/** Spawn a restricted-token child with piped standard streams. */
export const spawnPipedProcess = (api: Win32ProcessBindings, options: RestrictedProcessSpawnOptions): SpawnedPipedProcess => spawnPipedProcessImpl(api, options)

/** Spawn an inherited-stdio child inside a kill-on-close job using a restricted token. */
export const spawnInheritedJobProcess = (api: Win32ProcessBindings, options: RestrictedProcessSpawnOptions): SpawnedJobProcess => spawnInheritedJobProcessImpl(api, options)
