import { type TaskConversationView } from '@workspace/shared/resources'
import { questionAnswerText, type BlobRef, type TaskState } from '@workspace/shared/tasks'

import { assistantMessageId, decodeHistoryMessage, projectAssistantMessage, projectUserMessage } from './history-message.ts'

type Message = TaskConversationView['messages'][number]
const maxLogBytes = 2 * 1024 * 1024
const maxText = 64000

/** Project bounded local conversation text without exposing runtime prompts, reasoning or tool payloads. */
export const projectTaskConversation = (task: TaskState, read: (projectId: string, ref: BlobRef) => string, allowAssistant: boolean): TaskConversationView => {
  const result: TaskConversationView = { messages: [], truncated: false, unavailable: false }
  if (!task.agent) return result
  const messages: Message[] = []
  try {
    const prompt = read(task.projectId, task.agent.prompt)
    result.truncated ||= prompt.length > 8000
    messages.push({ id: 'prompt', role: 'user', text: prompt.slice(0, 8000), at: 0 })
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
      for (const [index, line] of chunks.join('').split('\n').entries()) {
        if (!line.trim()) continue
        let input: ReturnType<typeof decodeHistoryMessage>
        try {
          input = decodeHistoryMessage(line)
          const user = projectUserMessage(input)
          if (user) {
            // The Turn's first message is already represented by its prompt; Step input is additional history.
            if (!messages.some((message) => message.id === user.id) && (!user.source || user.id !== `command-${task.conversation?.turnId}`)) {
              const limit = user.source ? 16000 : 2000
              result.truncated ||= user.text.length > limit
              messages.push({ ...user, role: 'user', text: user.text.slice(0, limit) })
            }
            continue
          }
        } catch {
          if (index !== 0 || chunks.length === task.messages.length) result.unavailable = true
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
      const text = read(task.projectId, task.agent.draft)
      result.truncated ||= text.length > 10000
      const draft = text.slice(0, 10000)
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
