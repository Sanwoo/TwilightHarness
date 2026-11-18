import type { HistoryPin, TaskState } from '@workspace/shared'
import { BlobRefSchema, parseDto, Revision } from '@workspace/shared/common'
import { LifecycleEventSchema, TaskStateSchema } from '@workspace/shared/tasks'
import { Type } from 'typebox'
import type { ProfileResources } from '../app/profile-resources.ts'

export const ForkSeedSchema = Type.Object({ boundary: Revision, inheritedEventCount: Revision, task: TaskStateSchema, events: Type.Array(LifecycleEventSchema) }, { additionalProperties: false })
export const ForkRecordSchema = Type.Object(
  { revision: Type.Literal(1), seed: BlobRefSchema, ...ForkSeedSchema.properties, tools: Type.Optional(TaskStateSchema.properties.tools) },
  { additionalProperties: false },
)
type HistoryResources = Pick<ProfileResources, 'readTaskVersion' | 'readArtifact'>

/** Snapshot pins are immutable main-owned history, never executable tasks or fallback reads of a newer parent. */
export const readHistoryPin = (resources: HistoryResources, projectId: string, pin: HistoryPin): TaskState => {
  const saved = pin.snapshot ? parseDto(TaskStateSchema, JSON.parse(resources.readArtifact(projectId, pin.snapshot)) as unknown) : resources.readTaskVersion(pin.taskId, pin.version)
  if (saved.taskId !== pin.taskId || saved.version !== pin.version || saved.projectId !== projectId) throw new Error('History pin identity changed')
  return saved
}

/** Resolve an addressed round within this conversation's frozen lineage before opening message or tool bodies. */
export const readConversationTask = (
  resources: HistoryResources & Pick<ProfileResources, 'findTask' | 'conversations'>,
  input: { projectId: string; conversationId: string; taskId: string; taskVersion?: number },
): { task: TaskState; inherited: boolean; boundary?: number } => {
  const identity = resources.conversations.identities().find((row) => row.id === input.conversationId && row.projectId === input.projectId)
  if (!identity) throw new Error('Conversation unavailable')
  if (identity.rootTaskId === input.taskId || identity.taskIds.includes(input.taskId)) {
    const version = input.taskVersion ?? resources.findTask(input.taskId)?.version
    if (version === undefined) throw new Error('Round unavailable')
    const task = resources.readTaskVersion(input.taskId, version)
    if (task.projectId !== input.projectId) throw new Error('Conversation project mismatch')
    return { task, inherited: false }
  }
  const latest = resources.findTask(identity.latestTaskId)
  const source = !latest ? resources.conversations.catalog().entries.find((row) => row.id === input.conversationId)?.source : undefined
  const seed = source?.seed ? parseDto(ForkSeedSchema, JSON.parse(resources.readArtifact(input.projectId, source.seed)) as unknown) : undefined
  if (seed?.task.taskId === input.taskId && (input.taskVersion === undefined || seed.task.version === input.taskVersion)) return { task: seed.task, inherited: true, boundary: seed.boundary }
  const pin = (latest?.conversation?.history ?? seed?.task.conversation?.history)?.find((pin) => pin.taskId === input.taskId && (input.taskVersion === undefined || pin.version === input.taskVersion))
  if (!pin) throw new Error('Round does not belong to this conversation')
  return { task: readHistoryPin(resources, input.projectId, pin), inherited: true, boundary: pin.boundary }
}
