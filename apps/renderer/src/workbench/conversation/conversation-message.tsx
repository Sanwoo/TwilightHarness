import { useReadingVisible } from '../../hooks/reading-visibility.ts'
import { SentChatInput } from './sent-chat-input.tsx'
import { useContext, useEffect, useRef, useState, type ReactElement } from 'react'
import { HistoryRequestContext, HistoryExpansionContext } from './conversation-history-context.ts'
import { Button } from '@workspace/ui/components/button'
import { SafeMarkdown } from '../markdown/safe-markdown.tsx'
import { MessageCopy } from './message-copy.tsx'
import type { ConversationEntry } from '../execution/task-presentation.ts'

/** Expand a visibly truncated message through ordered, retryable chunks; partial text is never labelled complete. */
export const ConversationMessage = ({ entry, pending = false, taskVersion }: { entry: ConversationEntry; pending?: boolean; taskVersion?: number }): ReactElement => {
  const visible = useReadingVisible()
  const [requested, setRequested] = useState(false)
  const input = useContext(HistoryRequestContext)
  const restore = useContext(HistoryExpansionContext)
  const restoring = restore?.messageId === entry.id && restore?.taskId === entry.taskId
  const running = useRef(false)
  const identity = JSON.stringify([input?.scopeId, input?.generation, input?.projectId, input?.conversationId, input?.child, entry.id, entry.contentVersion])
  const [expanded, setExpanded] = useState({ identity, text: '', bytes: 0, cursor: entry.contentCursor, done: false, busy: false, error: false })
  if (expanded.identity !== identity) setExpanded({ identity, text: '', bytes: 0, cursor: entry.contentCursor, done: false, busy: false, error: false })
  const active = useRef(identity)
  const readingVisible = useRef(visible)
  useEffect(() => {
    readingVisible.current = visible
  }, [visible])
  useEffect((): (() => void) => {
    active.current = identity
    return (): void => {
      active.current = ''
    }
  }, [identity])
  /** Fetch sequential UTF-8 chunks, retaining the last acknowledged cursor for an exact retry. */
  const expand = async (): Promise<void> => {
    if (!input || !readingVisible.current || running.current || expanded.done) return
    running.current = true
    let text = expanded.text,
      bytes = expanded.bytes,
      cursor = expanded.cursor ?? entry.contentCursor
    setExpanded((state) => ({ ...state, busy: true, error: false }))
    try {
      while (cursor) {
        const result = await window.harness!.getConversationContent({ ...input, messageId: entry.id, contentCursor: cursor })
        if (active.current !== identity) return
        if (result.offset !== bytes) throw new Error('Message chunk gap')
        bytes += new TextEncoder().encode(result.text).byteLength
        text += result.text
        cursor = result.nextCursor ?? undefined
        setExpanded({ identity, text, bytes, cursor, done: !cursor, busy: !!cursor && readingVisible.current, error: false })
        if (!readingVisible.current) return
      }
    } catch {
      if (active.current === identity) setExpanded({ identity, text, bytes, cursor, done: false, busy: false, error: true })
    } finally {
      running.current = false
    }
  }
  useEffect((): (() => void) | undefined => {
    if ((!restoring && !requested) || !visible || pending || !entry.truncated || expanded.done || expanded.error) return
    const timer = setTimeout((): void => {
      void expand()
    }, 0)
    return (): void => clearTimeout(timer)
    // A restoration starts once per authorized identity; chunk updates and retries own their own cursor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restoring, requested, identity, pending, visible, expanded.busy])
  const text = expanded.text || entry.text
  const incomplete = entry.truncated && !expanded.done
  return (
    <div data-message-complete={entry.truncated && expanded.done ? 'true' : undefined}>
      {entry.source && entry.source.kind !== 'user' ? (
        <div className="conversation-note">
          <span>
            {entry.source.kind === 'user-question-reply' ? '问答回复' : '后台来源'}：{entry.source.kind} · {entry.source.kind === 'user-question-reply' ? entry.source.callId : entry.source.id}
          </span>
          <p>{text}</p>
        </div>
      ) : entry.role === 'user' ? (
        input && !input.child && taskVersion && (entry.id.startsWith('prompt') || entry.chatInputId) ? (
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
      ) : (
        <SafeMarkdown text={text} pending={pending || !!incomplete} />
      )}
      {incomplete ? (
        <div className="conversation-note">
          <p>{expanded.error ? '完整内容读取失败，已读取部分保留。' : `消息已截取 · 完整内容 ${entry.contentBytes?.toLocaleString() ?? '未知'} 字节`}</p>
          {entry.contentCursor ? (
            <Button
              variant="outline"
              size="sm"
              data-read-full-message
              disabled={expanded.busy}
              onClick={(): void => {
                setRequested(true)
                void expand()
              }}
            >
              {expanded.busy ? '正在分段读取…' : expanded.error ? '重试读取完整消息' : '读取完整消息'}
            </Button>
          ) : null}
        </div>
      ) : null}
      {!pending && !entry.interrupted && !incomplete ? <MessageCopy text={text} /> : null}
    </div>
  )
}
