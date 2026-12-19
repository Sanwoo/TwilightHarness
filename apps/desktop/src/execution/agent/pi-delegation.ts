import { initialAgentState, childAttempt } from './pi-actor.ts'
import { createHash, randomUUID } from 'node:crypto'
import { type ExecutionSettings, type DelegateBatch, type TaskState, type ChildState, defaultExecutionSettings, roleTools, taskTerminal } from '@workspace/shared/tasks'
import { type BlobRef, canonicalJson } from '@workspace/shared/common'

/** Report a rejected delegation plan as correctable model feedback, without masking storage failures. */
export class DelegationError extends Error {}

/** Derive the durable step key independently of model-generated tool call IDs. */
export const delegationKey = (task: TaskState, step: number, actorId = task.taskId): string => createHash('sha256').update(`${task.taskId}/${task.version}/${actorId}/${step}`).digest('hex')

/** Validate a bounded DAG and mint every child inside the caller's single main snapshot commit. */
export const delegateBatch = (
  state: TaskState,
  batch: DelegateBatch,
  step: number,
  blob: (text: string) => BlobRef,
  allowedInputs: string[],
  options: { requestId?: string; parentId?: string; parentAttempt?: number; settings?: ExecutionSettings; reserve?: (id: string) => boolean } = {},
): TaskState => {
  const parentId = options.parentId ?? state.taskId
  const settings = options.settings ?? defaultExecutionSettings()
  const parent = state.children.find((child) => child.id === parentId)
  const depth = (parent?.work?.depth ?? 0) + 1
  const key = options.requestId ?? delegationKey(state, step, parentId)
  const digest = createHash('sha256').update(canonicalJson(batch)).digest('hex')
  if (committedDelegationExists(state, key, digest)) return state
  validateDelegationPlan(state, batch, step, key, allowedInputs, options)
  const ids = new Map(batch.tasks.map((row) => [row.key, randomUUID()]))
  const { accepted, rejected } = admitDelegatedTasks(batch, depth, settings, options, ids)
  const children = buildDelegatedChildren(state, batch, accepted, rejected, ids, parentId, depth, options, blob)
  return {
    ...state,
    children: [...state.children, ...children],
    delegation: {
      step: state.delegation?.step ?? step,
      batches: [...(state.delegation?.batches ?? []), { key, digest, children: children.map((row): string => row.id), rejections: rejected, join: null }],
    },
  }
}

const committedDelegationExists = (state: TaskState, key: string, digest: string): boolean => {
  const previous = state.delegation?.batches.find((row): boolean => row.key === key)
  if (!previous) return false
  if (previous.digest !== digest) throw new DelegationError('Delegation step already committed with a different plan')
  return true
}

const validateDelegationPlan = (state: TaskState, batch: DelegateBatch, step: number, key: string, allowedInputs: string[], options: { requestId?: string }): void => {
  if (!state.agent || state.phase !== 'running' || (!options.requestId && step !== (state.delegation?.step ?? 0))) throw new DelegationError('Delegation state or step changed')
  const nodes = new Map(batch.tasks.map((row) => [row.key, row]))
  if (nodes.size !== batch.tasks.length) throw new DelegationError('Duplicate dependency key')
  const visited = new Set<string>()
  const active = new Set<string>()
  /** Reject cycles and dependencies outside this batch before writing child prompts. */
  const visit = (id: string): void => {
    if (active.has(id)) throw new DelegationError('Cyclic child dependencies')
    if (visited.has(id)) return
    const node = nodes.get(id)
    if (!node) throw new DelegationError('Dependency belongs to another task or batch')
    active.add(id)
    node.dependsOn.forEach(visit)
    active.delete(id)
    visited.add(id)
  }
  for (const row of batch.tasks) {
    if (!(row.role in roleTools) || row.inputIds.some((id): boolean => !allowedInputs.includes(id))) throw new DelegationError('Role or input permission exceeded')
    visit(row.key)
  }
}

interface DelegationRejection {
  key: string
  code: string
  message: string
}

const admitDelegatedTasks = (
  batch: DelegateBatch,
  depth: number,
  settings: ExecutionSettings,
  options: { reserve?: (id: string) => boolean },
  ids: Map<string, string>,
): { accepted: DelegateBatch['tasks']; rejected: DelegationRejection[] } => {
  const rejected: DelegationRejection[] = []
  const accepted = batch.tasks.filter((row) => {
    const code = depth > settings.maxDepth ? 'DEPTH_LIMIT_REACHED' : options.reserve && !row.dependsOn.length && !options.reserve(ids.get(row.key)!) ? 'ACTIVATION_LIMIT_REACHED' : null
    if (!code) return true
    rejected.push({
      key: row.key,
      code,
      message: code === 'DEPTH_LIMIT_REACHED' ? 'Delegation depth limit reached' : 'Active subagent capacity reached; submit a new start after capacity is released',
    })
    return false
  })
  let changed = true
  while (changed) {
    changed = false
    for (const row of accepted) {
      if (rejected.some((item) => item.key === row.key) || !row.dependsOn.some((key) => rejected.some((item) => item.key === key))) continue
      rejected.push({ key: row.key, code: 'DEPENDENCY_NOT_ADMITTED', message: 'A required dependency was not admitted' })
      changed = true
    }
  }
  return { accepted, rejected }
}

const buildDelegatedChildren = (
  state: TaskState,
  batch: DelegateBatch,
  accepted: DelegateBatch['tasks'],
  rejected: DelegationRejection[],
  ids: Map<string, string>,
  parentId: string,
  depth: number,
  options: { parentAttempt?: number },
  blob: (text: string) => BlobRef,
): ChildState[] =>
  accepted
    .filter((row) => !rejected.some((item) => item.key === row.key))
    .map((row): ChildState => ({
      id: ids.get(row.key)!,
      version: state.version,
      attempt: 1,
      phase: 'ready',
      work: {
        parentId,
        parentAttempt: options.parentAttempt ?? state.attempt,
        depth,
        role: row.role,
        goal: row.goal,
        expectedOutput: row.expectedOutput,
        necessity: row.necessity,
        required: row.required,
        dependencies: row.dependsOn.map((key): string => ids.get(key)!),
        tools: [...roleTools[row.role]],
        agent: initialAgentState({
          mode: state.agent!.mode,
          ...(state.agent!.model ? { model: state.agent!.model } : {}),
          sessionId: randomUUID(),
          inputIds: row.inputIds,
          prompt: blob(`Role: ${row.role}\nGoal: ${row.goal}\nExpected output: ${row.expectedOutput}\nAuthorized input IDs: ${JSON.stringify(row.inputIds)}`),
        }),
        messages: [],
        messageStart: 0,
        summary: '',
        automaticRetries: 0,
        attempts: [],
      },
    }))

/** Preserve past attempts and successful peers; retries preserve request and usage accounting. */
export const retryChild = (child: ChildState, automatic: boolean): ChildState => {
  const work = child.work
  if (work?.role === 'browser' && (automatic || child.phase === 'requires_review')) throw new Error('Browser effects require local review; cannot replay')
  if (!work || !['requires_review', 'cancelled', 'paused'].includes(child.phase) || (automatic && work.automaticRetries >= 1)) throw new Error('Child retry unavailable')
  const { delegation: _delegation, startRejection: _startRejection, ...retainedWork } = work
  const { completion: _completion, ...retainedAgent } = work.agent
  return {
    ...child,
    phase: 'ready',
    attempt: child.attempt + 1,
    work: {
      ...retainedWork,
      summary: '',
      automaticRetries: work.automaticRetries + (automatic ? 1 : 0),
      attempts: [...work.attempts, childAttempt(child)],
      messageStart: work.messages.length,
      agent: {
        ...retainedAgent,
        sessionId: randomUUID(),
        status: 'idle',
        context: [],
        checkpointMessages: work.messages.length,
        contextVersion: 0,
        pendingInputs: [],
        draft: null,
        notice: '',
      },
    },
  }
}

/** Owner pause covers all actors; a child command changes only its target Turn. */
export const stopChildren = (state: TaskState, phase: 'paused' | 'cancelled', parentId?: string): TaskState => {
  const targets = new Set(parentId ? [parentId] : state.children.map((child) => child.id))
  return {
    ...state,
    children: state.children.map((child): ChildState => (!targets.has(child.id) || !child.work || taskTerminal(child.phase) ? child : { ...child, phase })),
  }
}
