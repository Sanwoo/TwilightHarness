/** Admission validation for Session Inbox inputs: staged content, text limits and child settlement identity. */
import { canonicalJson } from '@workspace/shared/common'
import { chatInputContent, chatText, type InboxSend } from '@workspace/shared/sessions'
import { type TaskState, teamMessageBytes, teamMessageLimit } from '@workspace/shared/tasks'
import { subagentSettlementText } from '../execution/agent/subagent-settlements.ts'
import type { InboxExecutionResources } from './inbox-execution.ts'
import { admitChatInput, readChatSubmission, type ChatSubmission } from './chat-service.ts'

/** Reject empty inputs and unsupported followup wakeup settings before any authority work. */
const validateInboxCore = (input: InboxSend): void => {
  if (!input.content.length || !input.content.some((part) => part.kind !== 'text' || part.text.trim())) throw new Error('Inbox input is empty')
  if (input.target === 'next-turn' && !input.wakeup) throw new Error('A followup must request wakeup')
}

/** Revalidate staged chat content and its image/file authority before persistence. */
const validateStagedChatInput = (resources: InboxExecutionResources, task: TaskState, input: InboxSend, staged?: ChatSubmission): void => {
  const conversation = resources.conversations.find(task.taskId)
  const chat = staged ?? readChatSubmission(resources, task.projectId, input.chatInputId!)
  const content = chatInputContent(chat.document)
  if (content.some((part) => part.kind === 'file' && part.image) && task.authorization?.fileAccess !== true) throw new Error('Task image authority unavailable')
  if (canonicalJson(content) !== canonicalJson(input.content)) throw new Error('Staged Inbox content changed')
  if (conversation && chat.conversationId !== conversation.id && task.agent?.chatInputId !== input.chatInputId) throw new Error('Staged input belongs to another Session')
  admitChatInput(resources, chat, task.agent?.mode, task.agent?.model)
}

/** Staged inputs carry references and media; all other inputs must stay plain text. */
const validateStagedInbox = (resources: InboxExecutionResources, task: TaskState, input: InboxSend, staged?: ChatSubmission): void => {
  if (input.chatInputId) {
    validateStagedChatInput(resources, task, input, staged)
    return
  }
  if (input.content.some((part) => part.kind !== 'text')) throw new Error('References require staged input')
}

/** Team messages share one byte limit; ordinary messages use text and whole-input limits. */
const validateInboxTextLimits = (input: InboxSend, team: boolean): void => {
  if (team) {
    const content = input.content.map((part) => {
      if (part.kind !== 'text') throw new Error('Team messages require text content')
      return { type: 'text' as const, text: part.text }
    })
    if (teamMessageBytes(content) > teamMessageLimit) throw new Error('Inbox team input exceeds limit')
    return
  }
  const tooLong =
    input.content.some((part) => part.kind === 'text' && part.text.length > 8000) ||
    chatText({ version: 1, parts: input.content, attachments: [] }).length > (['schedule', 'goal'].includes(input.source.kind) ? 100000 : 8000)
  if (tooLong) throw new Error('Inbox input exceeds limit')
}

/** Settlement input must keep its original child/activation identity and verified source. */
const validateInboxSettlement = (resources: InboxExecutionResources, task: TaskState, input: InboxSend): void => {
  if (input.source.kind !== 'child' || !input.source.settlement) return
  const address = input.source.settlement
  if (input.source.id !== address.childId || input.id !== address.activationId || input.requestId !== address.activationId) throw new Error('Settlement input identity changed')
  subagentSettlementText(resources, task, address)
}

/** Validate one Inbox input in the original trust-boundary order. */
export const prepareInbox = (resources: InboxExecutionResources, task: TaskState, input: InboxSend, team: boolean, staged?: ChatSubmission): InboxSend => {
  validateInboxCore(input)
  validateStagedInbox(resources, task, input, staged)
  validateInboxTextLimits(input, team)
  validateInboxSettlement(resources, task, input)
  return input
}
