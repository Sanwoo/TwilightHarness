import type { SessionOperation, TaskState, ConversationTurn, WorkflowEvent, PlanState, GoalState, ForgeBinding, ForgeActionFact } from '@workspace/shared'

type DomainRecord = Partial<Pick<TaskState, 'agent'>> & {
  plan?: PlanState
  goal?: GoalState
  forge?: { bindings: ForgeBinding[]; actions: ForgeActionFact[] }
  turns?: ConversationTurn[]
  event?: WorkflowEvent
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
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

/** Encode actor facts, not mutable object paths. Old facts remain in the event stream. */
export const sessionOperations = (previous: unknown, next: unknown): SessionOperation[] => {
  const before = previous as (DomainRecord & Record<string, unknown>) | undefined
  const after = next as DomainRecord & Record<string, unknown>
  const event = after.agent?.lifecycle
  const domain: SessionOperation[] = event && event.id !== before?.agent?.lifecycle?.id ? [{ type: 'domain/event', data: event }] : []
  const compaction = after.agent?.compaction
  const workspace = after.agent?.workspaceChanges
  if (workspace && !same(workspace, before?.agent?.workspaceChanges)) domain.push({ type: 'domain/event', data: { namespace: 'harness.workspace', type: 'workspace/changes', ...workspace } })
  if (compaction && !same(compaction, before?.agent?.compaction)) domain.push({ type: 'domain/event', data: compaction })
  const plan = after.plan
  if (plan && plan.active !== (before?.plan?.active ?? false)) domain.push({ type: 'domain/event', data: { namespace: 'harness.plan', type: 'plan/mode', active: plan.active } })
  const todo = after.agent?.todoWrite
  if (todo && todo.id !== before?.agent?.todoWrite?.id) domain.push({ type: 'domain/event', data: todo })
  const prior = new Set(before?.agent?.presented?.map((row) => row.id))
  for (const delivery of after.agent?.presented ?? []) if (!prior.has(delivery.id)) domain.push({ type: 'domain/event', data: delivery })
  const goal = after.goal
  const oldGoal = before?.goal
  if (goal && (goal.id !== oldGoal?.id || goal.revision !== oldGoal.revision))
    domain.push({ type: 'domain/event', data: { namespace: 'harness.goal', type: previous ? 'goal/change' : 'goal/inherited', goal } })
  const admittedGoals = new Set(before?.turns?.filter((row) => row.goalAdmission).map((row) => row.id))
  for (const input of after.turns ?? []) {
    if (input.source.kind !== 'goal' || !input.goalAdmission || !input.taskId || admittedGoals.has(input.id)) continue
    domain.push({ type: 'domain/event', data: { namespace: 'harness.goal', type: 'goal/round', source: input.source, messageId: input.id, taskId: input.taskId, stepId: input.goalAdmission.stepId } })
  }
  const forge = after.forge
  const oldForge = before?.forge
  const bindings = new Set(oldForge?.bindings.map((row) => row.id))
  const actions = new Set(oldForge?.actions.map((row) => JSON.stringify(row)))
  for (const fact of forge?.bindings ?? []) if (!bindings.has(fact.id)) domain.push({ type: 'domain/event', data: { namespace: 'harness.forge', type: fact.ref ? 'pr/bound' : 'pr/unbound', fact } })
  for (const fact of forge?.actions ?? []) if (!actions.has(JSON.stringify(fact))) domain.push({ type: 'domain/event', data: { namespace: 'harness.forge', type: 'pr/action', fact } })
  const workflow = after.event
  if (workflow?.namespace === 'harness.workflow' && !same(workflow, before?.event)) domain.push({ type: 'domain/event', data: workflow })
  if (!before) return [{ type: 'record/created', data: next }, ...domain]
  const operations: SessionOperation[] = []
  const state: Record<string, unknown> = {}
  const removed: string[] = []
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (same(before[key], after[key])) continue
    if (key === 'messages') {
      const old = (before.messages ?? []) as unknown[]
      const messages = after.messages as unknown[]
      const append = old.length <= messages.length && old.every((value, index) => same(value, messages[index]))
      operations.push({ type: append ? 'message/append' : 'message/reset', data: append ? messages.slice(old.length) : messages })
    } else if (key === 'agent') operations.push({ type: 'agent/state', data: after.agent ?? null })
    else if (key === 'children') operations.push({ type: 'subagent/catalog', data: after.children })
    else if (Object.hasOwn(keyed, key)) {
      const type = keyed[key as keyof typeof keyed]
      const rows = (after[key] ?? []) as Record<string, unknown>[]
      const old = (before[key] ?? []) as Record<string, unknown>[]
      const beforeRows = new Map(old.map((row) => [identity(row), row]))
      const afterIds = new Set(rows.map(identity))
      for (const row of rows.filter((row) => !same(beforeRows.get(identity(row)), row)))
        operations.push({ type: key === 'tools' && row.result ? 'tool/result' : key === 'operationApprovals' && row.decision ? 'approval/decided' : type, data: { collection: key, record: row } })
      const removed = old.filter((row) => !afterIds.has(identity(row))).map(identity)
      if (removed.length) operations.push({ type, data: { collection: key, removed } })
    } else if (Object.hasOwn(after, key)) state[key] = after[key]
    else removed.push(key)
  }
  if (Object.keys(state).length || removed.length) operations.push({ type: 'state/transition', data: { values: state, removed } })
  return [...operations, ...domain]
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
    if (operation.type === 'state/transition') {
      const change = operation.data as { values: Record<string, unknown>; removed: string[] }
      for (const key of change.removed) delete state[key]
      for (const [key, value] of Object.entries(change.values)) {
        if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('Invalid actor field')
        state[key] = value
      }
    } else if (operation.type === 'agent/state') {
      if (operation.data === null) delete state.agent
      else state.agent = operation.data
    } else if (operation.type === 'message/append') state.messages = [...((state.messages ?? []) as unknown[]), ...(operation.data as unknown[])]
    else if (operation.type === 'message/reset') state.messages = operation.data
    else if (operation.type === 'subagent/catalog') state.children = operation.data
    else {
      const data = operation.data as { collection: string; record?: Record<string, unknown>; removed?: unknown[] }
      if (!Object.hasOwn(keyed, data.collection)) throw new Error('Invalid session collection')
      const rows = ((state[data.collection] ?? []) as Record<string, unknown>[]).filter((row) => !data.removed?.includes(identity(row)))
      if (data.record) {
        const index = rows.findIndex((row) => identity(row) === identity(data.record!))
        if (index < 0) rows.push(data.record)
        else rows[index] = data.record
      }
      state[data.collection] = rows
    }
  }
  return state
}
