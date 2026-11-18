import { useReadingVisible } from '../../hooks/reading-visibility.ts'
import { useState, type ReactElement } from 'react'
import type { ChatDocument, ChatReference, ChatScope } from '@workspace/shared'
import { localQueryKey, useLocalQuery } from '../../app/query-client.ts'
import { useResourceAccess } from '../resources/resource-catalog.ts'
import { Button } from '@workspace/ui/components/button'
import { ChatAttachmentList, ChatFilePreview } from './editor/chat-attachments.tsx'

/** Recover a sent input's private structured data; text history remains usable if metadata cannot be read. */
export const SentChatInput = ({ scope, taskId, taskVersion, chatInputId, text }: { scope: ChatScope; taskId: string; taskVersion: number; chatInputId?: string; text: string }): ReactElement => {
  const visible = useReadingVisible()
  const access = useResourceAccess(scope.projectId)
  const [preview, setPreview] = useState<ChatReference | null>(null)
  const result = useLocalQuery<ChatDocument | null>({
    queryKey: localQueryKey('sent-input', scope, scope.projectId, scope.conversationId, taskId, taskVersion, chatInputId, access),
    enabled: visible,
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    read: () => (chatInputId ? window.harness!.restoreChatInput({ ...scope, id: chatInputId }) : window.harness!.readChatInput({ ...scope, taskId, taskVersion })),
  })
  const document = result.data
  return (
    <>
      <div className="user-bubble">
        {document
          ? document.parts.map((part, index): ReactElement =>
              part.kind === 'text' ? (
                <span key={index}>{part.text}</span>
              ) : (
                <Button
                  key={index}
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-auto max-w-full py-1 text-left wrap-anywhere whitespace-normal"
                  title={`${part.kind} · ${part.id}`}
                  onClick={(): void => setPreview(part)}
                  disabled={part.kind !== 'file'}
                >
                  @{part.label}
                </Button>
              ),
            )
          : text}
      </div>
      {document ? <ChatAttachmentList items={document.attachments} open={setPreview} /> : null}
      {result.isError ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={(): void => {
            void result.refetch()
          }}
        >
          重试读取引用与附件
        </Button>
      ) : null}
      <ChatFilePreview key={preview?.id ?? 'closed'} scope={scope} taskId={taskId} reference={preview} onClose={(): void => setPreview(null)} />
    </>
  )
}
