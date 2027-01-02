/**
 * Module: renderer/settings/web-settings-state
 * Responsibility: web search settings query, session draft, conflict detection and save controller.
 * Boundary: owns web settings IPC reads and writes; form controls live in web-settings-parts.
 */
import { useState } from 'react'
import { toast } from 'sonner'
import { usePageVisible } from '../hooks/use-page-visible.ts'
import { canonicalJson } from '@workspace/shared/common'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { WebSearchConfig, WebSearchConfigKind, WebSettings } from '@workspace/shared/capabilities'
import { defaultOwnWebSearchConfig, defaultWebSearchConfig } from '@workspace/shared/capabilities'
import type { UseQueryResult } from '@tanstack/react-query'
import { localQueries, localQueryKey, useLocalQuery } from '../app/query-client.ts'
import { createSessionDraft, type Draft } from '../app/session-draft.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { desktopClient } from '../app/clients/settings.ts'
import { settleAsync } from '../app/async-result.ts'

/** Web settings query, editable draft, feedback and save action for the settings form. */
export interface WebSettingsController {
  reading: UseQueryResult<WebSettings>
  saved: WebSettings | null
  draft: Draft<{ config: WebSearchConfig; key: string; revision: number }>
  config: WebSearchConfig
  key: string
  conflict: boolean
  dirty: boolean
  busy: boolean
  setConfig: (config: WebSearchConfig) => void
  setKind: (kind: WebSearchConfigKind) => void
  setKey: (key: string) => void
  save: (clearKey?: boolean) => Promise<boolean>
}

const webDrafts = createSessionDraft<{ config: WebSearchConfig; key: string; revision: number }>()

/** Read web settings for the active scope and keep unsubmitted edits as a conflict-aware draft. */
export const useWebSettingsController = ({ scopeId, generation }: LocalScopeInput): WebSettingsController => {
  const visible = usePageVisible()
  const queryKey = localQueryKey('web-settings', { scopeId, generation })
  const reading = useLocalQuery({ queryKey, enabled: visible, read: () => desktopClient.getWebSettings({ scopeId, generation }) })
  const saved = reading.data ?? null
  const draft = webDrafts.useDraft({ scopeId, generation }, 'search', {
    config: saved?.config ?? defaultWebSearchConfig(),
    key: '',
    revision: saved?.revision ?? 0,
  })
  const { config, key } = draft.value
  const setConfig = (config: WebSearchConfig): void => draft.change({ config })
  const setKind = (kind: WebSearchConfigKind): void => {
    if (kind === config.kind) return
    const next =
      kind === saved?.config.kind
        ? saved.config
        : kind === 'keyless'
          ? defaultWebSearchConfig()
          : kind === 'custom-http'
            ? { ...defaultOwnWebSearchConfig(kind), baseURL: '' }
            : defaultOwnWebSearchConfig(kind)
    draft.change({ config: next, key: '' })
  }
  const setKey = (key: string): void => draft.change({ key })
  const conflict = draft.edited && !!saved && draft.value.revision !== saved.revision
  const dirty = !!saved && (canonicalJson(config) !== canonicalJson(saved.config) || key !== '')
  const [busy, setBusy] = useState(false)
  const save = async (clearKey = false): Promise<boolean> => {
    if (!saved || conflict) return false
    setBusy(true)
    const outcome = await settleAsync(async () => {
      const result = await desktopClient.saveWebSettings({
        scopeId,
        generation,
        expectedRevision: clearKey ? saved.revision : draft.value.revision,
        config: clearKey ? saved.config : config,
        ...(clearKey ? { clearKey: true } : key ? { key } : {}),
      })
      if (localQueries.getQueryCache().find({ queryKey, exact: true })) localQueries.setQueryData(queryKey, result)
      if (clearKey && (canonicalJson(config) !== canonicalJson(result.config) || key !== '')) draft.change({ revision: result.revision })
      else draft.reset(draft.value)
      return result
    })
    setBusy(false)
    if (!outcome.ok) {
      toast.error(`网页检索配置未保存：${ipcErrorMessage(outcome.error, '请重试。')}`, { id: 'web-settings-save' })
      return false
    }
    toast.success(clearKey ? '搜索凭据已撤销。' : '网页检索配置已保存。', { id: 'web-settings-save' })
    return true
  }
  return { reading, saved, draft, config, key, conflict, dirty, busy, setConfig, setKind, setKey, save }
}
