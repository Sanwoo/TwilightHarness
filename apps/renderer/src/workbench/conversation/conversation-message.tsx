import { useContext, type ReactElement } from 'react'
import type { ConversationHistoryRequest } from '@workspace/shared/resources'
import { Button } from '@workspace/ui/components/button'
import { HistoryRequestContext } from './conversation-history-context.ts'
import { SafeMarkdown } from '../markdown/safe-markdown.tsx'
import { SentChatInput } from './sent-chat-input.tsx'
import { MessageCopy } from './message-copy.tsx'
import type { ConversationEntry } from '../execution/task-presentation.ts'
import { useMessageExpansion } from './conversation-message-expansion.ts'

const MessageBody = ({
  entry,
  pending,
  text,
  incomplete,
  input,
  taskVersion,
}: {
  entry: ConversationEntry
  pending: boolean
  text: string
  incomplete: boolean
  input: ConversationHistoryRequest | null
  taskVersion?: number | undefined
}): ReactElement => {
  if (entry.source && entry.source.kind !== 'user')
    return (
      <div className="conversation-note">
        <span>
          {entry.source.kind === 'user-question-reply' ? '问答回复' : '后台来源'}：{entry.source.kind} · {entry.source.kind === 'user-question-reply' ? entry.source.callId : entry.source.id}
        </span>
        <p>{text}</p>
      </div>
    )
  if (entry.role === 'user') {
    return input && !input.child && taskVersion && (entry.id.startsWith('prompt') || entry.chatInputId) ? (
      <SentChatInput
        key={entry.chatInputId ?? entry.id}
        scope={{ scopeId: input.scopeId, generation: input.generation, projectId: input.projectId, conversationId: input.conversationId }}
        taskId={entry.taskId ?? input.taskId}
        taskVersion={taskVersion}
        chatInputId={entry.chatInputId}
        text={text}
      />
    ) : (
      <p className="user-bubble">{text}</p>
    )
  }
  return <SafeMarkdown text={text} pending={pending || !!incomplete} />
}

const MessageExpansionNotice = ({ entry, expanded, request }: { entry: ConversationEntry; expanded: ReturnType<typeof useMessageExpansion>['expanded']; request: () => void }): ReactElement => (
  <div className="conversation-note">
    <p>{expanded.error ? '完整内容读取失败，已读取部分保留。' : `消息已截取 · 完整内容 ${entry.contentBytes?.toLocaleString() ?? '未知'} 字节`}</p>
    {entry.contentCursor ? (
      <Button variant="outline" size="sm" data-read-full-message disabled={expanded.busy} onClick={request}>
        {expanded.busy ? '正在分段读取…' : expanded.error ? '重试读取完整消息' : '读取完整消息'}
      </Button>
    ) : null}
  </div>
)

/** Expand a visibly truncated message through ordered, retryable chunks; partial text is never labelled complete. */
export const ConversationMessage = ({ entry, pending: pendingInput, taskVersion }: { entry: ConversationEntry; pending?: boolean | undefined; taskVersion?: number | undefined }): ReactElement => {
  const pending = pendingInput === undefined ? false : pendingInput
  const input = useContext(HistoryRequestContext)
  const { expanded, incomplete, request } = useMessageExpansion(entry, pending)
  const text = expanded.text || entry.text
  return (
    <div data-message-complete={entry.truncated && expanded.done ? 'true' : undefined}>
      <MessageBody entry={entry} pending={pending} text={text} incomplete={incomplete} input={input} taskVersion={taskVersion} />
      {incomplete ? <MessageExpansionNotice entry={entry} expanded={expanded} request={request} /> : null}
      {!pending && !entry.interrupted && !incomplete ? <MessageCopy text={text} /> : null}
    </div>
  )
}
