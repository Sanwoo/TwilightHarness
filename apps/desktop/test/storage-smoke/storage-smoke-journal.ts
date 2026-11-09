import { join } from 'node:path'
import type { TaskState } from '@workspace/shared'

export const smokeSessionPath = (directory: string, task: TaskState): string =>
  join(directory, 'sessions-v2', encodeURIComponent(task.projectId), encodeURIComponent(task.conversation?.id ?? task.taskId), 'session.v2.jsonl.zstd')
