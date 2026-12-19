/**
 * Module: sessions/conversation-history-hash
 * Responsibility: stable SHA-256 hashing for immutable history identities, versions and content fingerprints.
 * Boundary: pure hashing helpers; no index or resource state.
 */
import { type TaskState } from '@workspace/shared/tasks'
import { createHash } from 'node:crypto'

/** Hash immutable identities and content without retaining complete bodies in the index. */
export const hash = (value: unknown): string =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex')
/** Pin the task version/attempt prefix while permitting new turns at the tail. */
export const versions = (tasks: TaskState[]): string => hash(tasks.map((task) => [task.taskId, task.version, task.attempt]))
