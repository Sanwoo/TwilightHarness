/**
 * Module: renderer/settings/web-settings-state
 * Responsibility: web search settings query, session draft, conflict detection and save controller.
 * Boundary: owns web settings IPC reads and writes; form controls live in web-settings-parts.
 */
import { useMergeState } from '../hooks/use-merge-state.ts'
import { usePageVisible } from '../hooks/use-page-visible.ts'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { WebSearchConfig, WebSearchConfigKind, WebSettings } from '@workspace/shared/capabilities'
import { defaultOwnWebSearchConfig, defaultWebSearchConfig } from '@workspace/shared/capabilities'
import type { UseQueryResult } from '@tanstack/react-query'
import { localQueries, localQueryKey, useLocalQuery } from '../app/query-client.ts'
import { createSessionDraft, type Draft } from '../app/session-draft.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { desktopClient } from '../app/clients/settings.ts'

/** Web settings query, editable draft, feedback and save action for the settings form. */
export interface WebSettingsController {
  reading: UseQueryResult<WebSettings>
  saved: WebSettings | null
  draft: Draft<{ config: WebSearchConfig; key: string; memory: boolean; revision: number }>
  config: WebSearchConfig
  key: string
  memory: boolean
  conflict: boolean
  busy: boolean
  message: string
  error: string
  setConfig: (config: WebSearchConfig) => void
  setKind: (kind: WebSearchConfigKind) => void
  setKey: (key: string) => void
  setMemory: (memory: boolean) => void
  save: (clearKey?: boolean) => Promise<void>
}

const webDrafts = createSessionDraft<{ config: WebSearchConfig; key: string; memory: boolean; revision: number }>()

/** Read web settings for the active scope and keep unsubmitted edits as a conflict-aware draft. */
export const useWebSettingsController = ({ scopeId, generation }: LocalScopeInput): WebSettingsController => {
  const visible = usePageVisible()
  const queryKey = localQueryKey('web-settings', { scopeId, generation })
  const reading = useLocalQuery({ queryKey, enabled: visible, read: () => desktopClient.getWebSettings({ scopeId, generation }) })
  const saved = reading.data ?? null
  const draft = webDrafts.useDraft({ scopeId, generation }, 'search', {
    config: saved?.config ?? defaultWebSearchConfig(),
    key: '',
    memory: saved?.persistence === 'memory' || !saved?.protectedStorage,
    revision: saved?.revision ?? 0,
  })
  const { config, key, memory } = draft.value
  const setConfig = (config: WebSearchConfig): void => draft.change({ config })
  const setKind = (kind: WebSearchConfigKind): void => {
    if (kind === config.kind) return
    draft.change({ config: kind === 'keyless' ? defaultWebSearchConfig() : defaultOwnWebSearchConfig(kind), key: '' })
  }
  const setKey = (key: string): void => draft.change({ key })
  const setMemory = (memory: boolean): void => draft.change({ memory })
  const conflict = draft.edited && !!saved && draft.value.revision !== saved.revision
  const [{ busy, message, error }, update] = useMergeState(() => ({ busy: false, message: '', error: '' }))
  const save = async (clearKey = false): Promise<void> => {
    if (!saved) return
    update({ busy: true, error: '', message: '' })
    try {
      const result = await desktopClient.saveWebSettings({
        scopeId,
        generation,
        expectedRevision: clearKey ? saved.revision : draft.value.revision,
        config: clearKey ? saved.config : config,
        ...(clearKey ? { clearKey: true } : key ? { key } : {}),
        persistence: memory ? 'memory' : 'protected',
      })
      if (localQueries.getQueryCache().find({ queryKey, exact: true })) localQueries.setQueryData(queryKey, result)
      if (!clearKey) draft.reset(draft.value)
      update({ message: clearKey ? '搜索凭据已撤销。' : '网页检索配置已保存。' })
    } catch (error: unknown) {
      update({ error: ipcErrorMessage(error, '配置未保存，请重试。') })
    } finally {
      update({ busy: false })
    }
  }
  return { reading, saved, draft, config, key, memory, conflict, busy, message, error, setConfig, setKind, setKey, setMemory, save }
}
