import type { Checkpoint, StoredSnapshot } from '@workspace/shared'
import { createSerialQueue } from '@workspace/shared/common'
import { parseStoredSnapshot } from '@workspace/shared/shell'

interface SnapshotBackend {
  read: () => unknown
  write: (snapshot: StoredSnapshot) => void
}
export interface RuntimeProbeStorage {
  checkpoint: () => Checkpoint
  commitCheckpoint: (value: Checkpoint) => Promise<Checkpoint>
  drain: () => Promise<void>
}

/** Retain the v2 envelope and publish only disk-confirmed checkpoints. */
export const createRuntimeProbeStorage = async (backend: SnapshotBackend): Promise<RuntimeProbeStorage> => {
  const stored = backend.read()
  let confirmed = stored === undefined ? { version: 2 as const, state: { checkpoint: { completedProbes: 0 } } } : structuredClone(parseStoredSnapshot(stored))
  const queue = createSerialQueue()
  let saveError: unknown
  return {
    checkpoint: (): Checkpoint => ({ ...confirmed.state.checkpoint }),
    commitCheckpoint: (value: Checkpoint): Promise<Checkpoint> => {
      const checkpoint = { ...value }
      return queue.run(async (): Promise<Checkpoint> => {
        try {
          const previous = confirmed.state.checkpoint.completedProbes
          if (checkpoint.completedProbes !== previous && checkpoint.completedProbes !== previous + 1) throw new Error('Checkpoint is out of sequence')
          const next = parseStoredSnapshot({ version: 2, state: { checkpoint } })
          backend.write(next)
          confirmed = next
          saveError = undefined
          return { ...checkpoint }
        } catch (error: unknown) {
          saveError = error
          throw error
        }
      })
    },
    drain: async (): Promise<void> => {
      await queue.drain()
      if (saveError) throw saveError
    },
  }
}
