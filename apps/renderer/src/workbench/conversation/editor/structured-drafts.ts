import { useEffect, useEffectEvent } from 'react'
import { create } from 'zustand'
import { type ChatDocument, type ChatScope, chatDocument } from '@workspace/shared/sessions'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { desktopClient } from '../../../app/clients/sessions.ts'

interface Entry {
  scope: ChatScope
  identity: string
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
const invalidationListeners = new Set<(key: string | undefined) => void>()
let epoch = 0
/** Key every in-memory entry by authenticated runtime scope and durable session identity. */
const keyFor = (scope: ChatScope): string => JSON.stringify([scope.scopeId, scope.generation, scope.projectId, scope.conversationId])
/** Merge one draft without touching another profile or session. */
const patch = (key: string, update: Partial<Entry>): void => {
  const entry = useDraftStore.getState()[key]
  if (entry) useDraftStore.setState({ [key]: { ...entry, ...update } })
}
/** Observe draft identity rotation or clearing so pending per-draft work can be discarded immediately. */
export const onStructuredDraftInvalidated = (listener: (key: string | undefined) => void): (() => void) => {
  invalidationListeners.add(listener)
  return (): void => {
    invalidationListeners.delete(listener)
  }
}
const notifyDraftInvalidated = (key: string | undefined): void => {
  for (const listener of invalidationListeners) listener(key)
}
/** Forget memory on account switch; main retains only that profile's durable drafts. */
export const clearStructuredDrafts = (): void => {
  epoch++
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear()
  saves.clear()
  useDraftStore.setState({}, true)
  notifyDraftInvalidated(undefined)
}
/** Hydrate once and ignore late replies from an old account, leaving failed loads retryable. */
export const loadStructuredDraft = async (scope: ChatScope, retry = false): Promise<void> => {
  const key = keyFor(scope)
  if (useDraftStore.getState()[key] && !retry) return
  const current = epoch
  if (useDraftStore.getState()[key]) notifyDraftInvalidated(key)
  useDraftStore.setState({ [key]: { scope, identity: crypto.randomUUID(), document: empty, revision: 0, ready: false, error: '', issues: [], saving: false, savedDocument: '' } })
  try {
    const result = await desktopClient.loadChatDraft(scope)
    if (current !== epoch) return
    const document = { ...result.document, submissionId: result.document.submissionId ?? crypto.randomUUID() }
    // Legacy drafts may remember a removed execution-mode choice; product drafts always run the selected real model.
    delete document.mode
    patch(key, {
      ...result,
      document,
      savedDocument: JSON.stringify(document),
      ready: true,
    })
  } catch {
    if (current === epoch) patch(key, { error: '草稿读取失败，重试后再编辑。' })
  }
}
/** Serialize writes and save newer edits after each acknowledgement; never clear on an uncertain write. */
const flushStructuredDraft = (scope: ChatScope): Promise<void> => {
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
  const pending = desktopClient
    .saveChatDraft({ ...scope, expectedRevision: entry.revision, document })
    .then((result): void => {
      if (current === epoch) patch(key, { revision: result.revision, saving: false, savedDocument: JSON.stringify(document) })
    })
    .catch(async (): Promise<void> => {
      // Recover a committed write whose IPC acknowledgement was lost, without overwriting later edits.
      if (current === epoch) {
        try {
          const recovered = await desktopClient.loadChatDraft(scope)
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
const scheduleStructuredDraftSave = (scope: ChatScope, key: string): void => {
  clearTimeout(timers.get(key))
  timers.set(
    key,
    setTimeout((): void => {
      void flushStructuredDraft(scope).catch((): void => {})
    }, 300),
  )
}

/** Preserve all structured fields and schedule an acknowledged business save after edits settle. */
export const changeStructuredDraft = (scope: ChatScope, document: ChatDocument, submissionId: string = crypto.randomUUID()): void => {
  const key = keyFor(scope)
  if (!useDraftStore.getState()[key]?.ready) return
  patch(key, { document: { ...document, submissionId }, issues: [], error: '' })
  scheduleStructuredDraftSave(scope, key)
}

/** Replace or clear a draft so pending work bound to the previous draft identity cannot attach to it. */
const replaceStructuredDraft = (scope: ChatScope, document: ChatDocument, submissionId: string = crypto.randomUUID()): void => {
  const key = keyFor(scope)
  if (!useDraftStore.getState()[key]?.ready) return
  patch(key, { identity: crypto.randomUUID(), document: { ...document, submissionId }, issues: [], error: '' })
  notifyDraftInvalidated(key)
  scheduleStructuredDraftSave(scope, key)
}
/** Restore a submitted input only while its destination draft and profile epoch remain unchanged. */
export const restoreStructuredDraft = async (scope: ChatScope, text: string, id?: string, intent: 'resend' | 'retry' = 'resend'): Promise<void> => {
  const key = keyFor(scope)
  const original = useDraftStore.getState()[key]
  if (!original?.ready) return
  const current = epoch
  try {
    const document = id ? await desktopClient.restoreChatInput({ ...scope, id }) : chatDocument(text)
    if (document && current === epoch && useDraftStore.getState()[key]?.document === original.document) replaceStructuredDraft(scope, document, intent === 'retry' ? id : undefined)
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
  prepare: () => Promise<{ id: string; text: string; document: ChatDocument }>
  acknowledge: (document: ChatDocument) => Promise<void>
} => {
  const key = keyFor(scope)
  const entry = useDraftStore((state) => state[key])
  const loadDraft = useEffectEvent((): void => {
    void loadStructuredDraft(scope)
  })
  useEffect((): void => {
    loadDraft()
  }, [key])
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
    prepare: () => prepareStructuredDraft(scope),
    acknowledge: (document) => acknowledgeStructuredDraft(scope, document),
  }
}
/** Read the latest value inside asynchronous attachment callbacks instead of reviving an old draft. */
export const currentStructuredDraft = (scope: ChatScope): ChatDocument | undefined => useDraftStore.getState()[keyFor(scope)]?.document
/** Stable identity for one loaded draft; edits keep it while restore, replacement, reload and clear rotate it. */
export const currentStructuredDraftIdentity = (scope: ChatScope): string | undefined => {
  const entry = useDraftStore.getState()[keyFor(scope)]
  return entry?.ready ? entry.identity : undefined
}

/** Subscribe command controls to readiness without subscribing the transcript to every edit. */
export const useStructuredDraftReady = (scope: ChatScope): boolean => {
  const key = keyFor(scope)
  const ready = useDraftStore((state) => state[key]?.ready ?? false)
  const loadDraft = useEffectEvent((): void => {
    void loadStructuredDraft(scope)
  })
  useEffect((): void => {
    loadDraft()
  }, [key])
  return ready
}

export const prepareStructuredDraft = async (scope: ChatScope): Promise<{ id: string; text: string; document: ChatDocument }> => {
  await flushStructuredDraft(scope)
  const key = keyFor(scope)
  const document = useDraftStore.getState()[key]!.document
  const validation = await desktopClient.loadChatDraft(scope)
  if (validation.issues.length) {
    if (useDraftStore.getState()[key]?.document.submissionId === document.submissionId) patch(key, { document: validation.document, issues: validation.issues })
    throw new Error(validation.issues[0])
  }
  const result = await desktopClient.prepareChatInput({ ...scope, id: document.submissionId!, document })
  return { ...result, document }
}

export const acknowledgeStructuredDraft = async (scope: ChatScope, document: ChatDocument): Promise<void> => {
  if (JSON.stringify(currentStructuredDraft(scope)) !== JSON.stringify(document)) return
  replaceStructuredDraft(scope, chatDocument())
  // The accepted command is final. The draft store owns save feedback and retry.
  const cleared = currentStructuredDraft(scope)
  await flushStructuredDraft(scope).catch((): void => {
    if (cleared && currentStructuredDraft(scope) === cleared) patch(keyFor(scope), { error: '任务已接收，草稿清理尚未保存。' })
  })
}

/** Drain the active profile's drafts, including edits arriving while an earlier save is acknowledged. */
export const flushAllStructuredDrafts = async (scope: LocalScopeInput): Promise<void> => {
  const current = epoch
  while (current === epoch) {
    const dirty = Object.entries(useDraftStore.getState()).filter(
      ([key, entry]) =>
        entry.ready && entry.scope.scopeId === scope.scopeId && entry.scope.generation === scope.generation && (saves.has(key) || entry.savedDocument !== JSON.stringify(entry.document)),
    )
    if (!dirty.length) return
    const results = await Promise.allSettled(dirty.map(([, entry]) => flushStructuredDraft(entry.scope)))
    if (results.some((result) => result.status === 'rejected')) throw new Error('草稿保存未确认，请重试保存。')
  }
  throw new Error('草稿所属工作区已变化，请重新确认退出。')
}
