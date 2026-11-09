import { useEffect } from 'react'
import { create } from 'zustand'
import { chatDocument, type ChatDocument, type ChatScope } from '@workspace/contracts'

interface Entry {
  scope: ChatScope
  document: ChatDocument
  revision: number
  ready: boolean
  error: string
  issues: string[]
  saving: boolean
  savedDocument: string
}
const empty = chatDocument()
const useDraftStore = create<Record<string, Entry>>(() => ({}))
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const saves = new Map<string, Promise<void>>()
let epoch = 0
/** Key every in-memory entry by authenticated runtime scope and durable session identity. */
const keyFor = (scope: ChatScope): string => JSON.stringify([scope.scopeId, scope.generation, scope.projectId, scope.conversationId])
/** Merge one draft without touching another profile or session. */
const patch = (key: string, update: Partial<Entry>): void => {
  const entry = useDraftStore.getState()[key]
  if (entry) useDraftStore.setState({ [key]: { ...entry, ...update } })
}
/** Forget memory on account switch; main retains only that profile's durable drafts. */
export const clearStructuredDrafts = (): void => {
  epoch++
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear()
  saves.clear()
  useDraftStore.setState({}, true)
}
/** Hydrate once and ignore late replies from an old account, leaving failed loads retryable. */
export const loadStructuredDraft = async (scope: ChatScope, retry = false): Promise<void> => {
  const key = keyFor(scope)
  if (useDraftStore.getState()[key] && !retry) return
  const current = epoch
  useDraftStore.setState({ [key]: { scope, document: empty, revision: 0, ready: false, error: '', issues: [], saving: false, savedDocument: '' } })
  try {
    const result = await window.harness!.loadChatDraft(scope)
    if (current !== epoch) return
    patch(key, { ...result, document: { ...result.document, submissionId: result.document.submissionId ?? crypto.randomUUID() }, ready: true })
  } catch {
    if (current === epoch) patch(key, { error: '草稿读取失败，重试后再编辑。' })
  }
}
/** Serialize writes and save newer edits after each acknowledgement; never clear on an uncertain write. */
export const flushStructuredDraft = (scope: ChatScope): Promise<void> => {
  const key = keyFor(scope)
  clearTimeout(timers.get(key))
  timers.delete(key)
  const previous = saves.get(key)
  if (previous) return previous.then(() => flushStructuredDraft(scope))
  const entry = useDraftStore.getState()[key]
  if (!entry?.ready) return Promise.reject(new Error('草稿尚未恢复。'))
  if (entry.savedDocument === JSON.stringify(entry.document)) return Promise.resolve()
  const current = epoch
  const document = entry.document
  patch(key, { saving: true, error: '' })
  const pending = window
    .harness!.saveChatDraft({ ...scope, expectedRevision: entry.revision, document })
    .then((result): void => {
      if (current === epoch) patch(key, { revision: result.revision, saving: false, savedDocument: JSON.stringify(document) })
    })
    .catch(async (): Promise<void> => {
      // Recover a committed write whose IPC acknowledgement was lost, without overwriting later edits.
      if (current === epoch) {
        try {
          const recovered = await window.harness!.loadChatDraft(scope)
          if (current === epoch && recovered.document.submissionId === document.submissionId && recovered.revision > entry.revision) {
            patch(key, { revision: recovered.revision, saving: false, savedDocument: JSON.stringify(document) })
            return
          }
        } catch {
          /* Keep the original unsaved editor content when revalidation also fails. */
        }
        if (current === epoch) patch(key, { saving: false, error: '草稿保存未确认，内容仍保留。请重试保存。' })
      }
      throw new Error('Draft save unconfirmed')
    })
    .finally((): void => {
      if (saves.get(key) === pending) saves.delete(key)
    })
  saves.set(key, pending)
  return pending
}
/** Preserve all structured fields and schedule an acknowledged business save after edits settle. */
export const changeStructuredDraft = (scope: ChatScope, document: ChatDocument, submissionId: string = crypto.randomUUID()): void => {
  const key = keyFor(scope)
  if (!useDraftStore.getState()[key]?.ready) return
  patch(key, { document: { ...document, submissionId }, issues: [], error: '' })
  clearTimeout(timers.get(key))
  timers.set(
    key,
    setTimeout((): void => {
      void flushStructuredDraft(scope).catch((): void => {})
    }, 300),
  )
}
/** Restore a submitted input only while its destination draft and profile epoch remain unchanged. */
export const restoreStructuredDraft = async (scope: ChatScope, text: string, id?: string, intent: 'resend' | 'retry' = 'resend'): Promise<void> => {
  const key = keyFor(scope)
  const original = useDraftStore.getState()[key]
  if (!original?.ready) return
  const current = epoch
  try {
    const document = id ? await window.harness!.restoreChatInput({ ...scope, id }) : chatDocument(text)
    if (document && current === epoch && useDraftStore.getState()[key]?.document === original.document) changeStructuredDraft(scope, document, intent === 'retry' ? id : undefined)
  } catch {
    if (current === epoch && useDraftStore.getState()[key]?.document === original.document) patch(key, { error: '结构化草稿恢复失败，请核验本机来源后重试。' })
  }
}
/** Expose one session draft plus guarded submission and acknowledgement operations. */
export const useStructuredDraft = (
  scope: ChatScope,
): {
  document: ChatDocument
  ready: boolean
  error: string
  issues: string[]
  saving: boolean
  change: (document: ChatDocument) => void
  retry: () => void
  prepare: (mode?: 'fake' | 'real') => Promise<{ id: string; text: string; document: ChatDocument }>
  acknowledge: (document: ChatDocument) => Promise<void>
} => {
  const key = keyFor(scope)
  const entry = useDraftStore((state) => state[key])
  useEffect((): void => {
    void loadStructuredDraft(scope)
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return {
    document: entry?.document ?? empty,
    ready: entry?.ready ?? false,
    error: entry?.error ?? '',
    issues: entry?.issues ?? [],
    saving: entry?.saving ?? false,
    change: (document): void => changeStructuredDraft(scope, document),
    retry: (): void => {
      if (entry?.ready) void flushStructuredDraft(scope).catch((): void => {})
      else void loadStructuredDraft(scope, true)
    },
    prepare: async (mode = 'fake') => {
      await flushStructuredDraft(scope)
      const document = useDraftStore.getState()[key]!.document
      const validation = await window.harness!.loadChatDraft(scope)
      if (validation.issues.length) {
        if (useDraftStore.getState()[key]?.document.submissionId === document.submissionId) patch(key, { document: validation.document, issues: validation.issues })
        throw new Error(validation.issues[0])
      }
      const result = await window.harness!.prepareChatInput({ ...scope, id: document.submissionId!, document, mode })
      return { ...result, document }
    },
    acknowledge: async (document): Promise<void> => {
      if (JSON.stringify(useDraftStore.getState()[key]?.document) !== JSON.stringify(document)) return
      changeStructuredDraft(scope, chatDocument())
      await flushStructuredDraft(scope)
    },
  }
}
/** Read the latest value inside asynchronous attachment callbacks instead of reviving an old draft. */
export const currentStructuredDraft = (scope: ChatScope): ChatDocument | undefined => useDraftStore.getState()[keyFor(scope)]?.document
