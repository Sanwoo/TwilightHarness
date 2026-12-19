import { type ChatAttachment, type ChatDocument, type ChatScope, chatImageFiles } from '@workspace/shared/sessions'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { imageAdmissionLimits } from '@workspace/shared/resources'
import { useEffect, useRef } from 'react'
import { useLocalView } from '../../../app/local-state.ts'
import { changeStructuredDraft, currentStructuredDraft } from './structured-drafts.ts'
import { desktopClient } from '../../../app/clients/sessions.ts'

const imports = new Map<Promise<ChatAttachment[]>, ChatScope>()
export const pendingChatAttachment = (scope?: LocalScopeInput): ChatScope | undefined =>
  [...imports.values()].find((input) => !scope || (input.scopeId === scope.scopeId && input.generation === scope.generation))

const createPlaceholders = (files: File[] | undefined, id: string, overflow: boolean, handles: { current: Map<string, File> }): ChatAttachment[] =>
  (overflow ? [undefined] : files?.length ? files : [undefined]).map((file, index) => {
    const key = index === 0 ? id : crypto.randomUUID()
    if (file) handles.current.set(key, file)
    return {
      id: key,
      name: file?.name.slice(0, 160).replace(/[\p{Cc}/\\]/gu, '_') || '选择附件',
      state: overflow ? 'failed' : 'preparing',
      ...(overflow ? { error: '最多添加 20 个附件，请减少选择后重试。' } : {}),
    }
  })

const reconcileImported = (scope: ChatScope, handles: { current: Map<string, File> }, placeholders: ChatAttachment[], items: ChatAttachment[]): void => {
  const active = useLocalView.getState().snapshot
  const current = currentStructuredDraft(scope)
  placeholders.forEach((placeholder, index): void => {
    if (items[index]?.state !== 'failed' || active?.scopeId !== scope.scopeId || active.generation !== scope.generation || !current?.attachments.some((item) => item.id === placeholder.id))
      handles.current.delete(placeholder.id)
  })
  if (active?.scopeId !== scope.scopeId || active.generation !== scope.generation || !current) return
  const pending = new Set(placeholders.map((item) => item.id))
  const available = current.attachments.filter((item) => !pending.has(item.id))
  if (!current.attachments.some((item) => pending.has(item.id))) return
  const next = items
    .map((item, index): ChatAttachment => ({ ...item, id: placeholders[index]?.id ?? item.id }))
    .filter((item, index) => !placeholders[index] || current.attachments.some((pending) => pending.id === item.id))
  const index = current.attachments.findIndex((item) => pending.has(item.id))
  const inserted: ChatAttachment[] =
    available.length + next.length > imageAdmissionLimits.count ? [{ ...current.attachments[index]!, state: 'failed', error: '最多添加 20 个附件，请减少选择后重试。' }] : next
  changeStructuredDraft(scope, { ...current, attachments: [...available.slice(0, index), ...inserted, ...available.slice(index)] })
}

/** Manage explicit file intake without reading file bytes or retaining native paths in renderer. */
export const useChatAttachments = (scope: ChatScope, disabled: boolean): { intake: (files?: File[], replace?: string) => void; remove: (id: string) => void; retry: (id: string) => void } => {
  const handles = useRef(new Map<string, File>())
  useEffect((): (() => void) => {
    const retained = handles.current
    return (): void => retained.clear()
  }, [scope.scopeId, scope.generation, scope.projectId, scope.conversationId])
  /** Reconcile late imports only with their still-present placeholder in the originating profile and draft. */
  const intake = (files?: File[], replace?: string): void => {
    if (disabled) return
    const document = currentStructuredDraft(scope)
    if (!document) return
    const id = replace ?? crypto.randomUUID()
    const rest = document.attachments.filter((item) => item.id !== id)
    if (rest.length >= imageAdmissionLimits.count) return
    const overflow = (files?.length ?? 1) + rest.length > imageAdmissionLimits.count
    const placeholders = createPlaceholders(files, id, overflow, handles)
    changeStructuredDraft(scope, { ...document, attachments: replace ? document.attachments.flatMap((item) => (item.id === replace ? placeholders : [item])) : [...rest, ...placeholders] })
    if (overflow) return
    const operation = files ? desktopClient.importChatFiles(scope, files) : desktopClient.chooseChatFiles(scope)
    imports.set(operation, scope)
    void operation
      .catch((error: unknown): ChatAttachment[] =>
        placeholders.map((placeholder) => ({ ...placeholder, state: 'failed', error: error instanceof Error ? error.message.slice(0, 300) : '准备未完成，请重试；重启后需要重新选择文件。' })),
      )
      .then((items): void => reconcileImported(scope, handles, placeholders, items))
      .finally((): void => {
        imports.delete(operation)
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

/** Match main's configured model limits without claiming that a prepared image has already been read by the model. */
const chatImageNotice = (document: ChatDocument, mode: 'fake' | 'real'): string => {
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

/** Derive submit availability and its image notice together for each composer render. */
export const attachmentSubmitState = (document: ChatDocument, mode: 'fake' | 'real'): { pending: boolean; notice: string } => {
  const notice = chatImageNotice(document, mode)
  return { pending: document.attachments.some((item) => item.state !== 'ready' || !item.file) || !!notice, notice }
}
