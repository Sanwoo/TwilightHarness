import { questionAnswerText, type BlobRef, type ConversationView, type TaskConversationView, type TaskState } from '@workspace/shared'

import { readHistoryPin } from './history-pin.ts'
import { projectAssistantMessage, assistantMessageId, projectInboxMessage, decodeHistoryMessage } from './assistant-message.ts'

type Message = TaskConversationView['messages'][number]
const maxLogBytes = 2 * 1024 * 1024
const maxText = 64000

/** Project bounded local conversation text without exposing runtime prompts, reasoning or tool payloads. */
export const projectTaskConversation = (task: TaskState, read: (projectId: string, ref: BlobRef) => string, allowAssistant: boolean): TaskConversationView => {
  const result: TaskConversationView = { messages: [], truncated: false, unavailable: false }
  if (!task.agent) return result
  const messages: Message[] = []
  try {
    messages.push({ id: 'prompt', role: 'user', text: read(task.projectId, task.agent.prompt).slice(0, 8000), at: 0 })
  } catch {
    result.unavailable = true
  }
  for (const receipt of task.control?.receipts ?? []) {
    if (receipt.result.status !== 'applied') continue
    const action = receipt.command.action
    const text = action.kind === 'submit_form' ? questionAnswerText(action.values) : null
    if (text) messages.push({ id: `command-${receipt.command.command_id}`, role: 'user', text, at: receipt.result.applied_at })
  }
  if (allowAssistant) {
    try {
      const chunks: string[] = []
      let bytes = 0
      for (const ref of task.messages.toReversed()) {
        if (bytes + ref.bytes > maxLogBytes) {
          result.truncated = true
          break
        }
        chunks.unshift(read(task.projectId, ref))
        bytes += ref.bytes
      }
      // Each persisted message is NDJSON and may span blobs; a partial first line is never exposed.
      for (const line of chunks.join('').split('\n')) {
        if (!line.trim()) continue
        let input: ReturnType<typeof decodeHistoryMessage>
        try {
          input = decodeHistoryMessage(line)
          const inbox = projectInboxMessage(input)
          if (inbox) {
            // The Turn's first message is already represented by its prompt; Step input is additional history.
            if (!messages.some((message) => message.id === inbox.id) && inbox.id !== `command-${task.conversation?.turnId}`) messages.push({ ...inbox, role: 'user', text: inbox.text.slice(0, 16000) })
            continue
          }
          if (input.role === 'user' && typeof input.steeringId === 'string' && typeof input.content === 'string' && typeof input.timestamp === 'number') {
            const id = `command-${input.steeringId}`
            if (!messages.some((message): boolean => message.id === id)) messages.push({ id, role: 'user', text: input.content.slice(0, 2000), at: input.timestamp })
            continue
          }
        } catch {
          result.unavailable = true
          continue
        }
        let value: ReturnType<typeof projectAssistantMessage>
        try {
          value = projectAssistantMessage(input)
        } catch {
          result.unavailable = true
          continue
        }
        if (!value) continue
        result.truncated ||= value.text.length > 10000
        const id = assistantMessageId(line, task)
        if (messages.some((message): boolean => message.id === id)) continue
        messages.push({
          id,
          role: 'assistant',
          text: value.text.slice(0, 10000),
          at: value.at,
          interrupted: value.interrupted,
        })
      }
    } catch {
      result.unavailable = true
    }
  } else if (task.messages.length) result.unavailable = true
  if (allowAssistant && task.agent.draft) {
    try {
      const draft = read(task.projectId, task.agent.draft).slice(0, 10000)
      if (draft && !messages.some((message): boolean => message.role === 'assistant' && message.text === draft))
        messages.push({ id: `draft-${task.taskId}`, role: 'assistant', text: draft, at: Math.max(0, ...messages.map((message): number => message.at)) + 1 })
    } catch {
      result.unavailable = true
    }
  }
  const prompt = messages.find((message): boolean => message.id === 'prompt')
  let remaining = maxText - (prompt?.text.length ?? 0)
  const recent: Message[] = []
  const candidates = messages.filter((item): boolean => item.id !== 'prompt')
  for (const message of candidates.toReversed()) {
    if (recent.length >= 79 || remaining < message.text.length) {
      result.truncated = true
      break
    }
    recent.push(message)
    remaining -= message.text.length
  }
  result.messages = [...(prompt ? [prompt] : []), ...recent.reverse()]
  return result
}

/** Combine pinned turns into one bounded product transcript while retaining each task's immutable execution log. */
export const projectConversationHistory = (
  task: TaskState,
  resources: Pick<import('../app/profile-services.ts').ProfileResources, 'readTaskVersion' | 'readArtifact' | 'projectSnapshot'> &
    Partial<Pick<import('../app/profile-services.ts').ProfileResources, 'taskBoundary'>>,
  allowAssistant: boolean,
  identity?: Omit<ConversationView, 'goal'>,
  outlineOnly = false,
  head?: { inherited: boolean; boundary?: number },
): TaskConversationView => {
  let unavailable = false
  const history: TaskState[] = []
  for (const pin of task.conversation?.history ?? []) {
    try {
      const saved = readHistoryPin(resources, task.projectId, pin)
      if (!history.some((item): boolean => item.taskId === saved.taskId && item.version === saved.version)) history.push(saved)
    } catch {
      unavailable = true
    }
  }
  const tasks = [...history, task]
  const project = resources.projectSnapshot(task.projectId)
  const authorized = tasks.map((item) => {
    const files = item.agent?.inputs?.files
    return (
      !!project &&
      !!files &&
      files.every(
        (pin) =>
          project.permissions.fileAccess &&
          project.files.some(
            (file) => file.readable && file.id === pin.fileId && file.version === pin.version && file.hash === pin.hash && project.grants.some((grant) => grant.id === file.grantId && grant.active),
          ),
      ) &&
      (allowAssistant || files.length === 0)
    )
  })
  return projectResolvedConversationHistory(tasks, resources, authorized, identity, outlineOnly, head, unavailable)
}

/** Project snapshots already resolved and authorized by the caller in this request. */
export const projectResolvedConversationHistory = (
  tasks: TaskState[],
  resources: Pick<import('../app/profile-services.ts').ProfileResources, 'readArtifact'> & Partial<Pick<import('../app/profile-services.ts').ProfileResources, 'taskBoundary'>>,
  authorized: boolean[],
  identity?: Omit<ConversationView, 'goal'>,
  outlineOnly = false,
  head?: { inherited: boolean; boundary?: number },
  unavailable = false,
): TaskConversationView => {
  const task = tasks.at(-1)!
  const history = tasks.slice(0, -1)
  let historyAuthorized = !unavailable
  const turns: NonNullable<TaskConversationView['turns']> = []
  const views = tasks.map((item, index): TaskConversationView => {
    historyAuthorized &&= authorized[index] === true
    const rootId = identity?.rootTaskId === item.taskId ? identity.firstTurnId : undefined
    const id = item.conversation?.turnId ?? rootId ?? item.taskId
    const previousPin = item.conversation?.history.at(-1)
    const previous = previousPin ? history.find((saved): boolean => saved.taskId === previousPin.taskId && saved.version === previousPin.version) : undefined
    const pin = task.conversation?.history.find((pin) => pin.taskId === item.taskId && pin.version === item.version)
    const inherited = head?.inherited || !!pin?.snapshot
    const boundary = pin?.boundary ?? (inherited ? (pin ? undefined : head?.boundary) : resources.taskBoundary?.(item.taskId, item.version, item.revision))
    turns.push({
      ...(boundary === undefined ? {} : { forkBoundary: boundary }),
      ...(inherited ? { inherited: true } : {}),
      ...(item.agent?.execution ? { execution: item.agent.execution } : {}),
      todos: historyAuthorized ? (item.agent?.todos ?? null) : null,
      ...(historyAuthorized && item.agent?.workspaceChanges && item.agent.workspaceChanges.turnId === item.agent.execution?.turnId ? { workspaceChanges: item.agent.workspaceChanges } : {}),
      id,
      taskId: item.taskId,
      taskVersion: item.version,
      attempt: item.attempt,
      revision: item.revision,
      order: index,
      preview: identity?.turns
        .find((turn): boolean => turn.taskId === item.taskId)
        ?.text.replace(/\s+/g, ' ')
        .slice(0, 120),
      phase: item.phase,
      elapsedMs: previousPin && !previous ? null : Math.max(0, (item.agent?.elapsedMs ?? 0) - (previous?.agent?.elapsedMs ?? 0)),
      toolCount: item.tools.length,
      completedTools: item.tools.filter((tool): boolean => !!tool.result && !tool.recovery).length,
    })
    const view = outlineOnly ? { messages: [], truncated: false, unavailable: !historyAuthorized } : projectTaskConversation(item, resources.readArtifact, historyAuthorized)
    return { ...view, messages: view.messages.map((message, order) => ({ ...message, taskId: item.taskId, turnId: id, order })) }
  })
  const messages = views.flatMap((view, index) =>
    view.messages.map((message) => ({ ...message, id: index === 0 && message.id === 'prompt' ? 'prompt' : message.id === 'prompt' ? `prompt-${tasks[index]!.taskId}` : message.id })),
  )
  let remaining = 64000
  const recent: TaskConversationView['messages'] = []
  for (const message of messages.toReversed()) {
    if (recent.length >= 80 || message.text.length > remaining) break
    recent.unshift(message)
    remaining -= message.text.length
  }
  return {
    messages: recent,
    turns: outlineOnly ? turns : turns.slice(-100),
    truncated: recent.length < messages.length || views.some((view): boolean => view.truncated),
    unavailable: unavailable || views.some((view): boolean => view.unavailable),
  }
}
