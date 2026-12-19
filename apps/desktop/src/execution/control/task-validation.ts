import { join } from 'node:path'
import { type TaskState, TaskStateSchema, roleTools } from '@workspace/shared/tasks'
import { type BlobRef, parseDto } from '@workspace/shared/common'
import type { ProjectState } from '../../storage/profile-storage-schema.ts'
import { readBlob } from '../../storage/local-files.ts'

/** Recognize revoked imported references without opening their retained immutable content. */
export const referenceAllowed = (row: ProjectState, ref: BlobRef): boolean => {
  const source = row.files.find((file): boolean => file.blob.id === ref.id)
  return !source || (row.permissions.fileAccess && source.readable && row.grants.some((grant): boolean => grant.id === source.grantId && grant.active))
}

/** Validate task ownership, scheduling limits and immutable references before hydration or commit. */
export const validateTaskState = (value: unknown, artifacts: string, project: (id: string) => ProjectState, verified = new Map<string, BlobRef>()): TaskState => {
  const state = parseDto(TaskStateSchema, value)
  const owner = project(state.projectId)
  validateTaskIdentity(state)
  validateTaskControl(state)
  validateTaskMailbox(state)
  validateTaskChildren(state)
  validateTaskReservations(state)
  verifyTaskRefs(state, collectTaskRefs(state), artifacts, owner, verified)
  return state
}

const validateTaskIdentity = (state: TaskState): void => {
  if (new Set(state.children.map((child): string => child.id)).size !== state.children.length || state.children.some((child): boolean => child.version < 1 || child.attempt < 1))
    throw new Error('Invalid centralized subtask state')
  if (state.version < 1 || state.attempt < 1) throw new Error('Invalid task version')
}

const validateTaskControl = (state: TaskState): void => {
  if (
    state.control &&
    (!state.owner_device_id ||
      new Set(state.control.receipts.map((row): string => row.command.command_id)).size !== state.control.receipts.length ||
      state.control.receipts.some((row): boolean => row.command.task_id !== state.taskId || row.result.command_id !== row.command.command_id || row.result.revision > state.revision))
  )
    throw new Error('Invalid remote inbox ownership or receipt')
}

const validateTaskMailbox = (state: TaskState): void => {
  for (const rows of [state.inbox ?? [], state.outbox ?? []]) {
    if (new Set(rows.map((row): string => row.id)).size !== rows.length || rows.some((row): boolean => row.sequence > state.sequence)) throw new Error('Invalid inbox/outbox sequence')
  }
}

const childAuthorityValid = (state: TaskState, child: TaskState['children'][number], work: NonNullable<TaskState['children'][number]['work']>): boolean =>
  !(
    child.version !== state.version ||
    work.agent.inputIds?.some((id): boolean => !state.agent?.inputIds?.includes(id)) ||
    (work.browser && (work.browser.owner !== child.id || work.role !== 'browser')) ||
    (work.parentId !== state.taskId && !state.children.some((parent) => parent.id === work.parentId && parent.work && parent.work.depth + 1 === work.depth)) ||
    (work.parentId === state.taskId && work.depth !== 1) ||
    (!work.subagent && work.tools.some((name): boolean => !(roleTools[work.role] as readonly string[]).includes(name)))
  )

const validateTaskChildren = (state: TaskState): void => {
  for (const child of state.children) {
    const work = child.work
    if (!work) {
      if (state.delegation) throw new Error('Child authority mismatch')
      continue
    }
    if (!childAuthorityValid(state, child, work)) throw new Error('Child authority mismatch')
    if (work.dependencies.some((id): boolean => id === child.id || !state.children.some((row): boolean => row.id === id))) throw new Error('Child dependency mismatch')
  }
}

const validateTaskReservations = (state: TaskState): void => {
  if (
    state.reservations &&
    (new Set(state.reservations.map((row): string => row.requestId)).size !== state.reservations.length ||
      state.reservations.some((row): boolean => row.actorId !== state.taskId && !state.children.some((child): boolean => child.id === row.actorId)))
  )
    throw new Error('Shared reservation mismatch')
}

const collectTaskRefs = (state: TaskState): BlobRef[] => [
  ...(state.conversation?.history.flatMap((pin): BlobRef[] => (pin.snapshot ? [pin.snapshot] : [])) ?? []),
  ...(state.reservations?.flatMap((row): BlobRef[] => [...row.context, ...(row.response ? [row.response] : [])]) ?? []),
  ...(state.delegation?.batches.flatMap((row): BlobRef[] => (row.join ? [row.join.payload] : [])) ?? []),
  ...state.children.flatMap((child): BlobRef[] =>
    child.work
      ? [
          child.work.agent.prompt,
          ...child.work.agent.context,
          ...(child.work.agent.contextResources?.flatMap((entry) => entry.content) ?? []),
          ...child.work.agent.pendingInputs,
          ...child.work.messages,
          ...(child.work.delegation?.batches.flatMap((batch) => (batch.join ? [batch.join.payload] : [])) ?? []),
          ...(child.work.agent.draft ? [child.work.agent.draft] : []),
          ...child.work.attempts.flatMap((attempt): BlobRef[] => attempt.context),
        ]
      : [],
  ),
  ...(state.agent ? [state.agent.prompt, ...state.agent.context, ...state.agent.pendingInputs, ...(state.agent.draft ? [state.agent.draft] : [])] : []),
  ...(state.agent?.contextResources?.flatMap((entry) => entry.content) ?? []),
  ...state.messages,
  ...state.tools.flatMap((tool): BlobRef[] => [tool.intent, ...(tool.result ? [tool.result] : []), ...(tool.artifacts ?? [])]),
  ...(state.inbox?.map((row): BlobRef => row.payload) ?? []),
  ...(state.outbox?.map((row): BlobRef => row.payload) ?? []),
]

const verifyTaskRefs = (state: TaskState, refs: BlobRef[], artifacts: string, owner: ProjectState, verified: Map<string, BlobRef>): void => {
  const seen = new Map<string, BlobRef>()
  const checked = new Map<string, BlobRef>()
  for (const ref of refs) {
    const previous = seen.get(ref.id)
    if (previous && (previous.hash !== ref.hash || previous.bytes !== ref.bytes)) throw new Error('Conflicting content reference')
    seen.set(ref.id, ref)
    if (!previous && referenceAllowed(owner, ref)) {
      const key = `${state.projectId}/${ref.id}`
      const cached = verified.get(key)
      if (!cached || cached.hash !== ref.hash || cached.bytes !== ref.bytes) readBlob(join(artifacts, state.projectId), ref)
      checked.set(key, ref)
    }
  }
  verified.clear()
  checked.forEach((ref, key) => verified.set(key, ref))
}
