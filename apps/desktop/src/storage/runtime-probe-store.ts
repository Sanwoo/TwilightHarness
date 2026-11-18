import type { StoredSnapshot } from '@workspace/shared'
import Conf from 'conf'
import { createRuntimeProbeStorage, type RuntimeProbeStorage } from './runtime-probe-checkpoints.ts'

/** Open the main-only shell probe store. */
export const openRuntimeProbeStorage = async (userData: string): Promise<RuntimeProbeStorage> => {
  const disk = new Conf<{ snapshot: StoredSnapshot }>({ configName: 'shell-state', cwd: userData, clearInvalidConfig: false })
  return createRuntimeProbeStorage({
    /** Read the sole persisted snapshot; no key comes from another process. */
    read: (): unknown => disk.get('snapshot'),
    /** Write atomically through Conf before acknowledging the caller. */
    write: (snapshot: StoredSnapshot): void => {
      disk.set('snapshot', snapshot)
    },
  })
}
