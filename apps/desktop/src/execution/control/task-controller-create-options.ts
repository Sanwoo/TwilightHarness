import type { InboxSource } from '@workspace/shared/sessions'
import type { TaskSessionPolicy } from '../approvals/operation-approvals.ts'

export type { TaskSessionPolicy } from '../approvals/operation-approvals.ts'

/** Optional create admission metadata for scheduled/new-session tasks. */
export interface TaskCreateOptions {
  taskId?: string
  source?: InboxSource
  literalPrompt?: boolean
  /** Applies only to a newly created root session; existing sessions, forks and chat submissions reject it. */
  sessionPolicy?: TaskSessionPolicy
}
