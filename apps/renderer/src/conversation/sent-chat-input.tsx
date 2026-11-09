import { useEffect, useState, type ReactElement } from 'react'
import type { ChatDocument, ChatReference, ChatScope } from '@workspace/contracts'
import { Button } from '@workspace/ui/components/button'
import { ChatAttachmentList, ChatFilePreview } from './editor/chat-attachments.tsx'

/** Recover a sent input's private structured data; text history remains usable if metadata cannot be read. */
export const SentChatInput = ({ scope, taskId, taskVersion, chatInputId, text }: { scope: ChatScope; taskId: string; taskVersion: number; chatInputId?: string; text: string }): ReactElement => {
  const [document, setDocument] = useState<ChatDocument | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [preview, setPreview] = useState<ChatReference | null>(null)
  useEffect((): (() => void) => {
    let stale = false
    void (chatInputId ? window.harness!.restoreChatInput({ ...scope, id: chatInputId }) : window.harness!.readChatInput({ ...scope, taskId, taskVersion }))
      .then((value): void => {
        if (!stale) {
          setDocument(value)
          setFailed(false)
        }
      })
      .catch((): void => {
        if (!stale) setFailed(true)
      })
    return (): void => {
      stale = true
    }
  }, [scope.scopeId, scope.generation, scope.projectId, scope.conversationId, taskId, taskVersion, chatInputId, attempt]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className="user-bubble">
        {document
          ? document.parts.map((part, index): ReactElement =>
              part.kind === 'text' ? (
                <span key={index}>{part.text}</span>
              ) : (
                <Button key={index} type="button" variant="secondary" size="sm" title={`${part.kind} · ${part.id}`} onClick={(): void => setPreview(part)} disabled={part.kind !== 'file'}>
                  @{part.label}
                </Button>
              ),
            )
          : text}
      </div>
      {document ? <ChatAttachmentList items={document.attachments} open={setPreview} /> : null}
      {failed ? (
        <Button size="sm" variant="ghost" onClick={(): void => setAttempt((value): number => value + 1)}>
          重试读取引用与附件
        </Button>
      ) : null}
      <ChatFilePreview key={preview?.id ?? 'closed'} scope={scope} taskId={taskId} reference={preview} onClose={(): void => setPreview(null)} />
    </>
  )
}
