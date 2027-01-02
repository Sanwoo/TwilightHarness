import { type ChatAttachment, type ChatDocument, type ChatScope, chatImageFiles } from '@workspace/shared/sessions'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { imageAdmissionLimits } from '@workspace/shared/resources'
import { useEffect, useRef } from 'react'
import { create } from 'zustand'
import { useLocalView } from '../../../app/local-state.ts'
import { changeStructuredDraft, currentStructuredDraft, currentStructuredDraftIdentity, onStructuredDraftInvalidated } from './structured-drafts.ts'
import { desktopClient } from '../../../app/clients/sessions.ts'
import { ipcErrorMessage } from '../../../app/ipc-error.ts'

const imports = new Map<Promise<ChatAttachment[]>, ChatScope>()
export const pendingChatAttachment = (scope?: LocalScopeInput): ChatScope | undefined =>
  [...imports.values()].find((input) => !scope || (input.scopeId === scope.scopeId && input.generation === scope.generation))

type NativeSelectionOutcome = { items: ChatAttachment[] } | { error: unknown }
interface PendingNativeSelection {
  id: string
  replace: string | undefined
  draftIdentity: string
  outcome: NativeSelectionOutcome | undefined
  invalidated: boolean
}
const nativeSelections = new Map<string, PendingNativeSelection[]>()
const scopeKey = (scope: ChatScope): string => JSON.stringify([scope.scopeId, scope.generation, scope.projectId, scope.conversationId])
const attachmentError = (error: unknown): string => ipcErrorMessage(error, '附件准备失败，请重试；重启后需要重新选择文件。').slice(0, 300)
const useNativeSelectionStore = create<{ pending: Record<string, number> }>()(() => ({ pending: {} }))
export const hasPendingNativeSelection = (scope: ChatScope): boolean => (useNativeSelectionStore.getState().pending[scopeKey(scope)] ?? 0) > 0
const adjustNativeSelection = (key: string, delta: number): void => {
  useNativeSelectionStore.setState((state) => {
    const count = (state.pending[key] ?? 0) + delta
    const pending = { ...state.pending }
    if (count > 0) pending[key] = count
    else delete pending[key]
    return { pending }
  })
}
const invalidateNativeSelections = (key: string | undefined): void => {
  if (key === undefined) {
    for (const queue of nativeSelections.values()) {
      queue.forEach((entry): void => {
        entry.invalidated = true
      })
    }
    nativeSelections.clear()
    useNativeSelectionStore.setState({ pending: {} })
    imports.clear()
    return
  }
  const queue = nativeSelections.get(key)
  if (queue) {
    queue.forEach((entry): void => {
      entry.invalidated = true
    })
    nativeSelections.delete(key)
    adjustNativeSelection(key, -queue.length)
  }
  for (const [operation, input] of imports) {
    if (scopeKey(input) === key) imports.delete(operation)
  }
}
onStructuredDraftInvalidated(invalidateNativeSelections)
const callAsync = <T>(operation: () => Promise<T>): Promise<T> => {
  try {
    return operation()
  } catch (error) {
    return Promise.reject(error)
  }
}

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

const commitNativeOutcome = (scope: ChatScope, entry: PendingNativeSelection, outcome: NativeSelectionOutcome): void => {
  const active = useLocalView.getState().snapshot
  const current = currentStructuredDraft(scope)
  if (active?.scopeId !== scope.scopeId || active.generation !== scope.generation || !current || currentStructuredDraftIdentity(scope) !== entry.draftIdentity) return
  const index = entry.replace ? current.attachments.findIndex((item) => item.id === entry.replace) : -1
  if (entry.replace && index < 0) return
  if ('error' in outcome) {
    const failed: ChatAttachment = { id: entry.id, name: '选择附件', state: 'failed', error: attachmentError(outcome.error) }
    const available = entry.replace ? current.attachments.filter((item) => item.id !== entry.replace) : current.attachments
    const attachments = entry.replace ? [...available.slice(0, index), failed, ...available.slice(index)] : [...available, failed]
    changeStructuredDraft(scope, { ...current, attachments })
    return
  }
  if (!outcome.items.length) return
  const available = entry.replace ? current.attachments.filter((item) => item.id !== entry.replace) : current.attachments
  const inserted: ChatAttachment[] =
    available.length + outcome.items.length > imageAdmissionLimits.count ? [{ id: entry.id, name: '选择附件', state: 'failed', error: '最多添加 20 个附件，请减少选择后重试。' }] : outcome.items
  const attachments = entry.replace ? [...available.slice(0, index), ...inserted, ...available.slice(index)] : [...available, ...inserted]
  changeStructuredDraft(scope, { ...current, attachments })
}

const flushNativeSelections = (scope: ChatScope, key: string): void => {
  const queue = nativeSelections.get(key)
  if (!queue) return
  while (queue.length) {
    const entry = queue[0]!
    if (!entry.outcome) break
    queue.shift()
    commitNativeOutcome(scope, entry, entry.outcome)
    adjustNativeSelection(key, -1)
    if (!queue.length) nativeSelections.delete(key)
  }
}

/** Manage explicit file intake without reading file bytes or retaining native paths in renderer. */
export const useChatAttachments = (
  scope: ChatScope,
  disabled: boolean,
): { pending: boolean; intake: (files?: File[], replace?: string) => void; remove: (id: string) => void; retry: (id: string) => void } => {
  const key = scopeKey(scope)
  const pending = useNativeSelectionStore((state): boolean => (state.pending[key] ?? 0) > 0)
  const handles = useRef(new Map<string, File>())
  useEffect((): (() => void) => {
    const retained = handles.current
    return (): void => retained.clear()
  }, [scope.scopeId, scope.generation, scope.projectId, scope.conversationId])
  /** Reconcile late imports only with their still-present placeholder in the originating profile and draft. */
  const intake = (files?: File[], replace?: string): void => {
    if (disabled || (files && !files.length)) return
    const document = currentStructuredDraft(scope)
    const draftIdentity = currentStructuredDraftIdentity(scope)
    if (!document || !draftIdentity) return
    const id = replace ?? crypto.randomUUID()
    const rest = document.attachments.filter((item) => item.id !== id)
    if (rest.length >= imageAdmissionLimits.count) return
    if (!files) {
      const entry: PendingNativeSelection = { id, replace, draftIdentity, outcome: undefined, invalidated: false }
      const queue = nativeSelections.get(key)
      if (queue) queue.push(entry)
      else nativeSelections.set(key, [entry])
      adjustNativeSelection(key, 1)
      const operation = callAsync(() => desktopClient.chooseChatFiles(scope))
      imports.set(operation, scope)
      void operation
        .then((items): void => {
          if (entry.invalidated) return
          entry.outcome = { items }
          flushNativeSelections(scope, key)
        })
        .catch((error: unknown): void => {
          if (entry.invalidated) return
          entry.outcome = { error }
          flushNativeSelections(scope, key)
        })
        .finally((): void => {
          imports.delete(operation)
        })
      return
    }
    const overflow = files.length + rest.length > imageAdmissionLimits.count
    const placeholders = createPlaceholders(files, id, overflow, handles)
    changeStructuredDraft(scope, { ...document, attachments: replace ? document.attachments.flatMap((item) => (item.id === replace ? placeholders : [item])) : [...rest, ...placeholders] })
    if (overflow) return
    const operation = callAsync(() => desktopClient.importChatFiles(scope, files))
    imports.set(operation, scope)
    void operation
      .catch((error: unknown): ChatAttachment[] => placeholders.map((placeholder) => ({ ...placeholder, state: 'failed', error: attachmentError(error) })))
      .then((items): void => reconcileImported(scope, handles, placeholders, items))
      .finally((): void => {
        imports.delete(operation)
      })
  }

  return {
    pending,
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
const chatImageNotice = (document: ChatDocument): string => {
  const images = chatImageFiles(document)
  const count = images.length
  if (images.some((image) => !image.imageSource)) return '图片缺少可信源信息，请重新添加图片。'
  if (images.reduce((total, image): number => total + image.imageSource!.bytes, 0) > imageAdmissionLimits.messageBytes) return '图片源文件合计最多 200 MiB，请减少图片引用或附件。'
  return count > imageAdmissionLimits.count ? '每条消息最多发送 20 张图片，请减少图片引用或附件。' : ''
}

/** Derive submit availability and its image notice together for each composer render. */
export const attachmentSubmitState = (document: ChatDocument, pendingSelection = false): { pending: boolean; notice: string } => {
  const notice = chatImageNotice(document)
  return { pending: pendingSelection || document.attachments.some((item) => item.state !== 'ready' || !item.file) || !!notice, notice }
}
