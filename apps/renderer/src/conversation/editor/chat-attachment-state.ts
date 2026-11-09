import { useRef } from 'react'
import { chatImageFiles, imageAdmissionLimits, type ChatAttachment, type ChatDocument, type ChatScope } from '@workspace/contracts'
import { currentStructuredDraft, changeStructuredDraft } from './structured-drafts.ts'
import { useLocalView } from '../../app/local-state.ts'

/** Manage explicit file intake without reading file bytes or retaining native paths in renderer. */
export const useChatAttachments = (scope: ChatScope, disabled: boolean): { intake: (files?: File[], replace?: string) => void; remove: (id: string) => void; retry: (id: string) => void } => {
  const handles = useRef(new Map<string, File>())
  /** Reconcile late imports only with their still-present placeholder in the originating profile and draft. */
  const intake = (files?: File[], replace?: string): void => {
    if (disabled) return
    const document = currentStructuredDraft(scope)
    if (!document) return
    const id = replace ?? crypto.randomUUID()
    const rest = document.attachments.filter((item) => item.id !== id)
    if (rest.length >= imageAdmissionLimits.count) return
    const overflow = (files?.length ?? 1) + rest.length > imageAdmissionLimits.count
    const placeholders: ChatAttachment[] = (overflow ? [undefined] : files?.length ? files : [undefined]).map((file, index) => {
      const key = index === 0 ? id : crypto.randomUUID()
      if (file) handles.current.set(key, file)
      return {
        id: key,
        name: file?.name.slice(0, 160).replace(/[\p{Cc}/\\]/gu, '_') || '选择附件',
        state: overflow ? 'failed' : 'preparing',
        ...(overflow ? { error: '最多添加 20 个附件，请减少选择后重试。' } : {}),
      }
    })
    changeStructuredDraft(scope, { ...document, attachments: [...rest, ...placeholders] })
    if (overflow) return
    const operation = files ? window.harness!.importChatFiles(scope, files) : window.harness!.chooseChatFiles(scope)
    void operation
      .catch((error: unknown): ChatAttachment[] =>
        placeholders.map((placeholder) => ({ ...placeholder, state: 'failed', error: error instanceof Error ? error.message.slice(0, 300) : '准备未完成，请重试；重启后需要重新选择文件。' })),
      )
      .then((items): void => {
        const active = useLocalView.getState().snapshot
        const current = currentStructuredDraft(scope)
        if (active?.scopeId !== scope.scopeId || active.generation !== scope.generation || !current) return
        const pending = new Set(placeholders.map((item) => item.id))
        const available = current.attachments.filter((item) => !pending.has(item.id))
        if (!current.attachments.some((item) => pending.has(item.id))) return
        const next = items
          .map((item, index): ChatAttachment => ({ ...item, id: placeholders[index]?.id ?? item.id }))
          .filter((item, index) => !placeholders[index] || current.attachments.some((pending) => pending.id === item.id))
        if (available.length + next.length > imageAdmissionLimits.count) {
          changeStructuredDraft(scope, { ...current, attachments: [...available, { ...placeholders[0]!, state: 'failed', error: '最多添加 20 个附件，请减少选择后重试。' }] })
          return
        }
        changeStructuredDraft(scope, { ...current, attachments: [...available, ...next] })
      })
  }

  return {
    intake,
    remove: (id): void => {
      const document = currentStructuredDraft(scope)
      if (document) changeStructuredDraft(scope, { ...document, attachments: document.attachments.filter((item): boolean => item.id !== id) })
      handles.current.delete(id)
    },
    retry: (id): void => {
      const file = handles.current.get(id)
      intake(file ? [file] : undefined, id)
    },
  }
}

/** Disallow submit until every attachment is an acknowledged input snapshot. */
export const attachmentsPending = (document: ChatDocument, mode: 'fake' | 'real' = 'fake'): boolean =>
  document.attachments.some((item): boolean => item.state !== 'ready' || !item.file) || !!chatImageNotice(document, mode)
/** Match main's configured model limits without claiming that a prepared image has already been read by the model. */
export const chatImageNotice = (document: ChatDocument, mode: 'fake' | 'real'): string => {
  const images = chatImageFiles(document)
  const count = images.length
  if (images.some((image) => !image.imageSource)) return '图片缺少可信源信息，请重新添加图片。'
  if (images.reduce((total, image): number => total + image.imageSource!.bytes, 0) > imageAdmissionLimits.messageBytes) return '图片源文件合计最多 200 MiB，请减少图片引用或附件。'
  return count > imageAdmissionLimits.count
    ? '每条消息最多发送 20 张图片，请减少图片引用或附件。'
    : count && mode === 'fake'
      ? '模拟模式不支持图片；图片仅存本机，尚未发送。请移除图片或选择真实模型并确认授权。'
      : ''
}
