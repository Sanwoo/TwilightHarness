/**
 * Module: renderer/plugins/declarative-setting-state
 * Responsibility: declarative plugin setting draft, bridge read synchronization and save controller.
 * Boundary: owns plugin slot reads/writes and conflict state; settings view stays in declarative-setting.
 */
import { useEffect, useState } from 'react'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { JsonValue } from '@workspace/shared/common'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { createSessionDraft } from '../app/session-draft.ts'
import { desktopClient } from '../app/clients/plugins.ts'

/** Draft, conflict and save state for one declarative plugin settings slot. */
export interface DeclarativeSettingController {
  draft: string
  revision: number | null
  setDraft: (text: string) => void
  busy: boolean
  message: string
  loading: boolean
  conflict: boolean
  readingError: string
  retry: () => void
  reload: () => void
  rebase: () => void
  save: () => Promise<void>
}

const declarativeDrafts = createSessionDraft<{ text: string; revision: number | null }>()

const parseSettingSnapshot = (value: unknown): { text: string; revision: number } => {
  if (!value || typeof value !== 'object' || !('revision' in value) || typeof value.revision !== 'number' || !('value' in value)) throw new Error('设置需返回 revision 和 value')
  return { text: JSON.stringify(value.value, null, 2), revision: value.revision }
}

/** Synchronize a declarative plugin setting draft with the main process revision. */
export const useDeclarativeSettingController = (pluginId: string, id: string, scope: LocalScopeInput): DeclarativeSettingController => {
  const [saved, setSaved] = useState({ text: '', revision: null as number | null })
  const editor = declarativeDrafts.useDraft(scope, JSON.stringify([pluginId, id]), saved)
  const { text: draft, revision } = editor.value
  const setDraft = (text: string): void => editor.change({ text })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [attempt, setAttempt] = useState(0)
  const request = JSON.stringify([scope.scopeId, scope.generation, pluginId, id, attempt])
  const [reading, setReading] = useState({ key: '', error: '' })
  const loading = reading.key !== request
  const conflict = editor.edited && saved.revision !== null && revision !== saved.revision
  const accept = (value: unknown): void => setSaved(parseSettingSnapshot(value))
  useEffect(() => {
    let active = true
    void desktopClient
      .readPluginSlot({ ...scope, pluginId, slot: 'settings', id })
      .then((value) => {
        if (active) {
          accept(value)
          setReading({ key: request, error: '' })
        }
      })
      .catch((error: unknown) => {
        if (active) setReading({ key: request, error: String(error) })
      })
    return () => {
      active = false
    }
  }, [scope, pluginId, id, request])
  const save = async (): Promise<void> => {
    if (revision === null) return
    setBusy(true)
    setMessage('')
    try {
      accept(await desktopClient.writePluginSetting({ ...scope, pluginId, id, expectedRevision: revision, value: JSON.parse(draft) as JsonValue }))
      editor.reset(editor.value)
      setMessage('已保存')
    } catch (error: unknown) {
      setMessage(ipcErrorMessage(error, '设置保存失败'))
      setAttempt((value) => value + 1)
    } finally {
      setBusy(false)
    }
  }
  const retry = (): void => setAttempt((value) => value + 1)
  const reload = (): void => editor.reset()
  const rebase = (): void => editor.change({ revision: saved.revision })
  return { draft, revision, setDraft, busy, message, loading, conflict, readingError: reading.error, retry, reload, rebase, save }
}
