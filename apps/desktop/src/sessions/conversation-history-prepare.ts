/**
 * Module: sessions/conversation-history-prepare
 * Responsibility: synchronize reader scope, resolve authorized task lineages, reconcile index checkpoints and steering identities.
 * Boundary: validates permissions and ownership before touching cached indexes; scanning stays in the index module.
 */
import { type ConversationHistoryRequest, type TaskConversationView } from '@workspace/shared/resources'
import { type TaskState } from '@workspace/shared/tasks'
import { childHistoryInput, resolveSubagent } from '../execution/agent/subagent-access.ts'
import { emptyIndex, hash, type Index, observeEvent, sameRef, type Resources, taskPrefix, type TaskPrefix } from './conversation-history-index.ts'
import { createHistoryRead, filesAuthorized, type HistoryHead, type HistoryRead, projectOutline } from './conversation-history-model.ts'
import { invalidateHistoryPrefix } from './conversation-history-cursor.ts'
import type { ConversationHistoryState } from './conversation-history-state.ts'
import { readConversationTask } from './history-pin.ts'

/** Prepared authorized history reader state for one request. */
export interface PreparedHistory {
  tasks: TaskState[]
  index: Index
  binding: string
  view: TaskConversationView
  steering: Map<string, string>
}
interface ResolvedHistorySource {
  child?: ReturnType<typeof resolveSubagent> | undefined
  task: TaskState
  head: HistoryHead
}

const synchronizeHistoryState = (state: ConversationHistoryState, resources: Resources): void => {
  if (state.owner !== resources || state.generation !== `${resources.scope.scopeId}:${resources.scope.generation}`) {
    state.unsubscribe?.()
    state.indexes.clear()
    state.contents.clear()
    state.unsubscribe = resources.subscribeSessionEvents?.((session, event): void => {
      state.indexes.forEach((index) => {
        if (index.session === session) observeEvent(index, event)
      })
    })
    state.owner = resources
    state.generation = `${resources.scope.scopeId}:${resources.scope.generation}`
  }
}

const emptyConversationResult = (resources: Resources, input: ConversationHistoryRequest, read: HistoryRead): PreparedHistory | undefined => {
  const session = resources.conversations.identities().find((row) => row.id === input.conversationId && row.projectId === input.projectId)
  if (!input.child && session?.rootTaskId === input.taskId && input.taskVersion === 0 && !resources.findTask(input.taskId)) {
    const conversation = resources.conversations.find(input.taskId)!
    const metadata = resources.conversations.catalog().entries.find((row) => row.id === session.id)
    if (!metadata?.source && !conversation.turns.length && read.project(input.projectId))
      return {
        tasks: [],
        binding: hash([input.scopeId, input.generation, input.projectId, input.conversationId]),
        index: { ...emptyIndex(input.conversationId), done: true },
        view: { messages: [], turns: [], truncated: false, unavailable: false },
        steering: new Map(),
      }
  }
  return undefined
}

const resolveHistoryTask = (resources: Resources, input: ConversationHistoryRequest, read: HistoryRead): ResolvedHistorySource => {
  const child = input.child ? resolveSubagent(resources, childHistoryInput(input)) : undefined
  const addressed = input.child ? undefined : readConversationTask(resources, input)
  const task = child ? child.actor : addressed!.task
  const identity = input.child || addressed?.inherited ? undefined : resources.conversations.find(task.taskId)
  if (task.version !== input.taskVersion || task.projectId !== input.projectId || (!addressed?.inherited && (identity?.id ?? task.conversation?.id ?? task.taskId) !== input.conversationId))
    throw new Error('History ownership changed')
  const head: HistoryHead = { task, identity, inherited: !!(addressed?.inherited || child?.inherited), boundary: addressed?.boundary }
  read.head = head
  return { child, task, head }
}

const authorizeHistoryTurns = (
  state: ConversationHistoryState,
  input: ConversationHistoryRequest,
  read: HistoryRead,
  task: TaskState,
): { tasks: TaskState[]; turns: { task: TaskState; authorized: boolean }[] } => {
  const tasks = [...(task.conversation?.history ?? []).map((pin) => read.pin(task.projectId, pin)), task]
  const project = read.project(input.projectId)
  const turns = tasks.map((task) => ({ task, authorized: task.projectId === input.projectId && filesAuthorized(task, project) }))
  if (!project || turns.some((turn) => !turn.authorized)) {
    state.indexes.clear()
    state.contents.clear()
    throw new Error('History permission revoked')
  }
  return { tasks, turns }
}

const sameTaskPrefix = (prior: TaskPrefix, next: TaskPrefix): boolean =>
  prior.taskId === next.taskId &&
  prior.version === next.version &&
  prior.attempt === next.attempt &&
  prior.contextVersion === next.contextVersion &&
  sameRef(prior.prompt, next.prompt) &&
  sameRef(prior.draft, next.draft) &&
  prior.messages.length === next.messages.length &&
  prior.messages.every((ref, i) => sameRef(ref, next.messages[i])) &&
  prior.receipts.length === next.receipts.length &&
  prior.receipts.every((key, i) => key === next.receipts[i]) &&
  prior.requests.length === next.requests.length &&
  prior.requests.every((key, i) => key === next.requests[i])

const findChangedPrefix = (index: Index | undefined, observed: TaskPrefix[]): number => {
  if (!index) return 0
  return observed.findIndex((next, position) => {
    const prior = index.observed[position]
    return !prior || !sameTaskPrefix(prior, next)
  })
}

const prefixReplaced = (prior: TaskPrefix, next: TaskPrefix): boolean =>
  prior.taskId !== next.taskId ||
  prior.version !== next.version ||
  prior.attempt !== next.attempt ||
  prior.contextVersion !== next.contextVersion ||
  !sameRef(prior.prompt, next.prompt) ||
  prior.messages.length > next.messages.length ||
  prior.messages.some((ref, i) => !sameRef(ref, next.messages[i])) ||
  prior.receipts.length > next.receipts.length ||
  prior.receipts.some((key, i) => key !== next.receipts[i]) ||
  prior.requests.some((key, i) => key !== next.requests[i])

const isReplacedIndex = (index: Index | undefined, observed: TaskPrefix[]): boolean => {
  if (!index) return false
  return (
    observed.length < index.observed.length ||
    index.observed.some((prior, position) => {
      const next = observed[position]
      return !next || prefixReplaced(prior, next)
    })
  )
}

const createHistoryIndex = (state: ConversationHistoryState, resources: Resources, session: string, binding: string): Index => {
  const index = emptyIndex(session)
  for (const event of resources.sessionEvents?.(index.session) ?? []) observeEvent(index, event)
  state.indexes.delete(binding)
  if (state.indexes.size >= 4) state.indexes.delete(state.indexes.keys().next().value!)
  state.indexes.set(binding, index)
  return index
}

const resumeHistoryIndex = (resources: Resources, index: Index, tasks: TaskState[], changed: number): void => {
  // Resume the earliest changed suffix; committed messages keep their original positions.
  if (changed < index.task) {
    const position = index.positions.get(changed)!
    index.task = changed
    Object.assign(index, position)
    const retained = new Set(tasks.slice(0, changed + 1).map((task) => task.taskId))
    invalidateHistoryPrefix(index.entries)
    index.entries = index.entries.filter(
      (entry) => entry.message.taskId !== undefined && retained.has(entry.message.taskId) && !(entry.message.taskId === tasks[changed]!.taskId && entry.message.id.startsWith('draft-')),
    )
    index.byId = new Map(index.entries.map((entry) => [`${entry.message.taskId}/${entry.message.id}`, entry]))
  }
  index.done = false
  if (!resources.subscribeSessionEvents) for (const event of resources.sessionEvents?.(index.session) ?? []) observeEvent(index, event)
}

const reconcileHistoryIndex = (state: ConversationHistoryState, resources: Resources, input: ConversationHistoryRequest, tasks: TaskState[], binding: string): Index => {
  const observed = tasks.map(taskPrefix)
  let index = state.indexes.get(binding)
  let changed = findChangedPrefix(index, observed)
  const replaced = isReplacedIndex(index, observed)
  if (!index || replaced) {
    index = createHistoryIndex(state, resources, input.child?.id ?? input.conversationId, binding)
    changed = 0
  } else if (changed !== -1) {
    resumeHistoryIndex(resources, index, tasks, changed)
  }
  if (changed !== -1) index.signature = hash(tasks.map((task) => [task.taskId, task.version, task.attempt, task.revision]))
  index.observed = observed
  return index
}

const collectSteering = (child: ReturnType<typeof resolveSubagent> | undefined): Map<string, string> => {
  const steering = new Map<string, string>()
  if (!child) return steering
  for (const receipt of child.actor.control?.receipts ?? []) {
    const action = receipt.command.action
    if (receipt.result.status !== 'applied' || action.kind !== 'continue_child') continue
    const input = child.child.work!.inputs?.find((input) => input.requestId === action.requestId)
    // Replayed commands may add receipts for the same input; the first receipt owns its displayed identity.
    if (input && !steering.has(input.content.id)) steering.set(input.content.id, `command-${receipt.command.command_id}`)
  }
  return steering
}

/** Resolve and authorize one history request, reconciling its cached index before scanning. */
export const prepareHistory = (state: ConversationHistoryState, resources: Resources, input: ConversationHistoryRequest, read = createHistoryRead(resources)): PreparedHistory => {
  if (state.disposed) throw new Error('History reader disposed')
  synchronizeHistoryState(state, resources)
  if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new Error('Stale history scope')
  const empty = emptyConversationResult(resources, input, read)
  if (empty) return empty
  const { child, task, head } = resolveHistoryTask(resources, input, read)
  const { tasks, turns } = authorizeHistoryTurns(state, input, read, task)
  const binding = hash([input.scopeId, input.generation, input.projectId, input.conversationId, ...(input.child ? [input.taskId, input.taskVersion, input.child] : [])])
  const index = reconcileHistoryIndex(state, resources, input, tasks, binding)
  const view = projectOutline(resources, { ...head, turns, missing: false })
  const steering = collectSteering(child)
  return { tasks, index, binding, view, steering }
}
