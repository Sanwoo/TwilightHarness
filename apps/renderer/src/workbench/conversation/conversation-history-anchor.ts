import type { ConversationHistoryRequest, TaskConversationView } from '@workspace/shared/resources'
import type { ReadingAnchor } from '@workspace/shared/shell'

export interface MessageIndexCache {
  messages: TaskConversationView['messages'] | undefined
  ids: Set<string>
}

/** Capture the first visible stable message and its pixel offset within the scroll viewport. */
export const captureReadingAnchor = ({
  viewport,
  messages,
  index,
  input,
  following,
}: {
  viewport: HTMLDivElement | null
  messages: TaskConversationView['messages'] | undefined
  index: MessageIndexCache
  input: ConversationHistoryRequest
  following: boolean
}): ReadingAnchor | null => {
  if (!viewport || !viewport.clientHeight) return null
  if (index.messages !== messages) {
    index.messages = messages
    index.ids = new Set(messages?.map((message) => message.id))
  }
  const top = viewport.getBoundingClientRect().top
  const elements = viewport.querySelectorAll<HTMLElement>('[data-message-id]')
  let first = 0
  let end = elements.length
  while (first < end) {
    const middle = (first + end) >>> 1
    if (elements[middle]!.getBoundingClientRect().bottom <= top + 1) first = middle + 1
    else end = middle
  }
  while (first < elements.length && !index.ids.has(elements[first]!.dataset.messageId ?? '')) first++
  const message = elements[first]
  const taskId = message?.closest<HTMLElement>('[data-turn-task]')?.dataset.turnTask
  return message && taskId
    ? {
        projectId: input.projectId,
        conversationId: input.conversationId,
        taskId,
        messageId: message.dataset.messageId!,
        offset: message.getBoundingClientRect().top - top,
        following,
        expanded: !!message.querySelector('[data-message-complete="true"]'),
      }
    : null
}
