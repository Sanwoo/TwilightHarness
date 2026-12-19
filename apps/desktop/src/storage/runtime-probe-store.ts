import type { StoredSnapshot } from '@workspace/shared/shell'
import { join } from 'node:path'
import { cleanupJsonPartials, readJsonFile, writeJsonFile } from './atomic-json.ts'
import { createRuntimeProbeStorage, type RuntimeProbeStorage } from './runtime-probe-checkpoints.ts'

/** Open the main-only shell probe store. */
export const openRuntimeProbeStorage = async (userData: string): Promise<RuntimeProbeStorage> => {
  cleanupJsonPartials(userData, 'shell-state')
  const path = join(userData, 'shell-state.json')
  return createRuntimeProbeStorage({
    /** Read the sole persisted snapshot; no key comes from another process. */
    read: (): unknown => {
      const value = readJsonFile(path)
      return value && typeof value === 'object' && 'snapshot' in value ? (value as { snapshot?: unknown }).snapshot : undefined
    },
    /** Write atomically before acknowledging the caller. */
    write: (snapshot: StoredSnapshot): void => {
      writeJsonFile(path, { snapshot })
    },
  })
}
