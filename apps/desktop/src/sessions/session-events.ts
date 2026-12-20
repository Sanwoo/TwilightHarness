import type { SessionOperation, ConversationTurn } from '@workspace/shared/sessions'
import type { TaskState, PlanState, GoalState } from '@workspace/shared/tasks'
import type { WorkflowEvent, ForgeBinding, ForgeActionFact } from '@workspace/shared/capabilities'

type DomainRecord = Partial<Pick<TaskState, 'agent'>> & {
  plan?: PlanState
  goal?: GoalState
  forge?: { bindings: ForgeBinding[]; actions: ForgeActionFact[] }
  turns?: ConversationTurn[]
  event?: WorkflowEvent
}
type DomainDocument = DomainRecord & Record<string, unknown>

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b)
const identity = (row: Record<string, unknown>): unknown => row.requestId ?? row.runId ?? row.id ?? (row.command as { command_id?: string } | undefined)?.command_id
const keyed = {
  reservations: 'request/record',
  tools: 'tool/intent',
  runs: 'run/record',
  inbox: 'delivery/record',
  outbox: 'delivery/record',
  entries: 'catalog/record',
  turns: 'conversation/record',
  receipts: 'receipt/record',
  operationApprovals: 'approval/asked',
  approvalPolicies: 'approval/policy',
} as const

/** Lifecycle, workspace and compaction actor facts in publication order. */
const agentFactOperations = (before: DomainDocument | undefined, after: DomainDocument): SessionOperation[] => {
  const domain: SessionOperation[] = []
  const event = after.agent?.lifecycle
  if (event && event.id !== before?.agent?.lifecycle?.id) domain.push({ type: 'domain/event', data: event })
  const workspace = after.agent?.workspaceChanges
  if (workspace && !same(workspace, before?.agent?.workspaceChanges)) domain.push({ type: 'domain/event', data: { namespace: 'harness.workspace', type: 'workspace/changes', ...workspace } })
  const compaction = after.agent?.compaction
  if (compaction && !same(compaction, before?.agent?.compaction)) domain.push({ type: 'domain/event', data: compaction })
  return domain
}

/** Plan mode, todo updates and presented-delivery facts in publication order. */
const progressFactOperations = (before: DomainDocument | undefined, after: DomainDocument): SessionOperation[] => {
  const domain: SessionOperation[] = []
  const plan = after.plan
  if (plan && plan.active !== (before?.plan?.active ?? false)) domain.push({ type: 'domain/event', data: { namespace: 'harness.plan', type: 'plan/mode', active: plan.active } })
  const todo = after.agent?.todoWrite
  if (todo && todo.id !== before?.agent?.todoWrite?.id) domain.push({ type: 'domain/event', data: todo })
  const prior = new Set(before?.agent?.presented?.map((row) => row.id))
  for (const delivery of after.agent?.presented ?? []) if (!prior.has(delivery.id)) domain.push({ type: 'domain/event', data: delivery })
  return domain
}

/** Goal changes and admitted goal rounds in publication order. */
const goalFactOperations = (before: DomainDocument | undefined, after: DomainDocument): SessionOperation[] => {
  const domain: SessionOperation[] = []
  const goal = after.goal
  const oldGoal = before?.goal
  if (goal && (goal.id !== oldGoal?.id || goal.revision !== oldGoal.revision))
    domain.push({ type: 'domain/event', data: { namespace: 'harness.goal', type: before ? 'goal/change' : 'goal/inherited', goal } })
  const admittedGoals = new Set(before?.turns?.filter((row) => row.goalAdmission).map((row) => row.id))
  for (const input of after.turns ?? []) {
    if (input.source.kind !== 'goal' || !input.goalAdmission || !input.taskId || admittedGoals.has(input.id)) continue
    domain.push({ type: 'domain/event', data: { namespace: 'harness.goal', type: 'goal/round', source: input.source, messageId: input.id, taskId: input.taskId, stepId: input.goalAdmission.stepId } })
  }
  return domain
}

/** Forge binding and action facts in publication order. */
const forgeFactOperations = (before: DomainDocument | undefined, after: DomainDocument): SessionOperation[] => {
  const domain: SessionOperation[] = []
  const forge = after.forge
  const oldForge = before?.forge
  const bindings = new Set(oldForge?.bindings.map((row) => row.id))
  const actions = new Set(oldForge?.actions.map((row) => JSON.stringify(row)))
  for (const fact of forge?.bindings ?? []) if (!bindings.has(fact.id)) domain.push({ type: 'domain/event', data: { namespace: 'harness.forge', type: fact.ref ? 'pr/bound' : 'pr/unbound', fact } })
  for (const fact of forge?.actions ?? []) if (!actions.has(JSON.stringify(fact))) domain.push({ type: 'domain/event', data: { namespace: 'harness.forge', type: 'pr/action', fact } })
  return domain
}

/** Workflow facts are emitted only when the nested workflow event changes. */
const workflowFactOperations = (before: DomainDocument | undefined, after: DomainDocument): SessionOperation[] => {
  const workflow = after.event
  return workflow?.namespace === 'harness.workflow' && !same(workflow, before?.event) ? [{ type: 'domain/event', data: workflow }] : []
}

const domainOperations = (before: DomainDocument | undefined, after: DomainDocument): SessionOperation[] => [
  ...agentFactOperations(before, after),
  ...progressFactOperations(before, after),
  ...goalFactOperations(before, after),
  ...forgeFactOperations(before, after),
  ...workflowFactOperations(before, after),
]

/** Diff one keyed actor collection into record, removal and specialized result operations. */
const collectionOperations = (key: string, before: Record<string, unknown>, after: Record<string, unknown>): SessionOperation[] => {
  const operations: SessionOperation[] = []
  const type = keyed[key as keyof typeof keyed]
  const rows = (after[key] ?? []) as Record<string, unknown>[]
  const old = (before[key] ?? []) as Record<string, unknown>[]
  const beforeRows = new Map(old.map((row) => [identity(row), row]))
  const afterIds = new Set(rows.map(identity))
  for (const row of rows.filter((row) => !same(beforeRows.get(identity(row)), row)))
    operations.push({ type: key === 'tools' && row.result ? 'tool/result' : key === 'operationApprovals' && row.decision ? 'approval/decided' : type, data: { collection: key, record: row } })
  const removed = old.filter((row) => !afterIds.has(identity(row))).map(identity)
  if (removed.length) operations.push({ type, data: { collection: key, removed } })
  return operations
}

const messagesOperations = (before: Record<string, unknown>, after: Record<string, unknown>): SessionOperation[] => {
  if (before.messages === after.messages) return []
  const beforeMessages = before.messages
  const afterMessages = after.messages
  if (Array.isArray(beforeMessages) && Array.isArray(afterMessages) && beforeMessages.length === afterMessages.length && beforeMessages.every((value, index) => same(value, afterMessages[index])))
    return []
  const old = (beforeMessages ?? []) as unknown[]
  const messages = afterMessages as unknown[]
  const append = old.length <= messages.length && old.every((value, index) => same(value, messages[index]))
  return [{ type: append ? 'message/append' : 'message/reset', data: append ? messages.slice(old.length) : messages }]
}

/** Translate one changed actor field into its wire operation form. */
const applyFieldDiff = (key: string, before: Record<string, unknown>, after: Record<string, unknown>, operations: SessionOperation[], state: Record<string, unknown>, removed: string[]): void => {
  if (key === 'messages') operations.push(...messagesOperations(before, after))
  else if (same(before[key], after[key])) return
  else if (key === 'agent') operations.push({ type: 'agent/state', data: after.agent ?? null })
  else if (key === 'children') operations.push({ type: 'subagent/catalog', data: after.children })
  else if (Object.hasOwn(keyed, key)) operations.push(...collectionOperations(key, before, after))
  else if (Object.hasOwn(after, key)) state[key] = after[key]
  else removed.push(key)
}

const diffRecordOperations = (before: Record<string, unknown>, after: Record<string, unknown>): SessionOperation[] => {
  const operations: SessionOperation[] = []
  const state: Record<string, unknown> = {}
  const removed: string[] = []
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) applyFieldDiff(key, before, after, operations, state, removed)
  if (Object.keys(state).length || removed.length) operations.push({ type: 'state/transition', data: { values: state, removed } })
  return operations
}

/** Encode actor facts, not mutable object paths. Old facts remain in the event stream. */
export const sessionOperations = (previous: unknown, next: unknown): SessionOperation[] => {
  const before = previous as DomainDocument | undefined
  const after = next as DomainDocument
  const domain = domainOperations(before, after)
  if (!before) return [{ type: 'record/created', data: next }, ...domain]
  return [...diffRecordOperations(before, after), ...domain]
}

/** Apply one state transition while rejecting prototype-polluting actor fields. */
const applyStateTransition = (state: Record<string, unknown>, change: { values: Record<string, unknown>; removed: string[] }): void => {
  for (const key of change.removed) delete state[key]
  for (const [key, value] of Object.entries(change.values)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('Invalid actor field')
    state[key] = value
  }
}

/** Apply one keyed collection record or removal to the replayed state. */
const applyCollectionOperation = (state: Record<string, unknown>, data: { collection: string; record?: Record<string, unknown>; removed?: unknown[] }): void => {
  if (!Object.hasOwn(keyed, data.collection)) throw new Error('Invalid session collection')
  const rows = ((state[data.collection] ?? []) as Record<string, unknown>[]).filter((row) => !data.removed?.includes(identity(row)))
  if (data.record) {
    const index = rows.findIndex((row) => identity(row) === identity(data.record!))
    if (index < 0) rows.push(data.record)
    else rows[index] = data.record
  }
  state[data.collection] = rows
}

/** Apply one non-creation operation to an existing state document. */
const applyOperation = (state: Record<string, unknown>, operation: SessionOperation): void => {
  if (operation.type === 'state/transition') applyStateTransition(state, operation.data as { values: Record<string, unknown>; removed: string[] })
  else if (operation.type === 'agent/state') {
    if (operation.data === null) delete state.agent
    else state.agent = operation.data
  } else if (operation.type === 'message/append') state.messages = [...((state.messages ?? []) as unknown[]), ...(operation.data as unknown[])]
  else if (operation.type === 'message/reset') state.messages = operation.data
  else if (operation.type === 'subagent/catalog') state.children = operation.data
  else applyCollectionOperation(state, operation.data as { collection: string; record?: Record<string, unknown>; removed?: unknown[] })
}

export const replaySessionOperations = (previous: unknown, operations: SessionOperation[]): unknown => {
  let state = structuredClone(previous) as Record<string, unknown> | undefined
  for (const operation of operations) {
    if (operation.type === 'domain/event') continue
    if (operation.type === 'record/created') {
      state = structuredClone(operation.data) as Record<string, unknown>
      continue
    }
    if (!state) throw new Error('Session event precedes creation')
    applyOperation(state, operation)
  }
  return state
}
