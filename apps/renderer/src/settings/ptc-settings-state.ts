/**
 * Module: renderer/settings/ptc-settings-state
 * Responsibility: PTC user setting draft, validation, read synchronization and save controller.
 * Boundary: owns plugin bridge reads/writes and draft conflict checks; controls live in ptc-settings-parts.
 */
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import type { PtcUserSettings } from '@workspace/shared/capabilities'
import { defaultPtcUserSettings, isValidPtcSettings, ptcSettingsIssues, ptcUserSettings, resolvePtcSettings, type PtcSettings, type PtcSettingsIssue } from '@workspace/shared/capabilities'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'
import { createSessionDraft, type Draft } from '../app/session-draft.ts'
import { settleAsync } from '../app/async-result.ts'
import { useSetting } from './use-setting.ts'
import { useLocalView } from '../app/local-state.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'

/** State, validation errors and save action for the PTC settings form. */
export interface PtcSettingsController {
  draft: Draft<{ config: PtcUserSettings; revision: number }>
  state: { revision: number; value: PtcUserSettings } | null
  config: PtcUserSettings
  setConfig: (update: PtcUserSettings | ((config: PtcUserSettings) => PtcUserSettings)) => void
  conflict: boolean
  rebase: () => void
  reload: () => void
  saving: boolean
  reading: { error: string; loading: boolean; reload: () => void }
  valid: boolean
  errors: Map<keyof PtcUserSettings, string>
  save: () => Promise<void>
}

const ptcDrafts = createSessionDraft<{ config: PtcUserSettings; revision: number }>()

const issueMessages = {
  'script-mode': '保留 Script 变量仅适用于 Script 语法。',
  'timeout-limit': '默认执行时限不能超过最大执行时限。',
  'message-envelope': '控制消息上限至少需要容纳输出上限和 16384 字节的消息封装。',
} satisfies Record<PtcSettingsIssue['code'], string>

const buildPtcErrors = (settings: PtcSettings): Map<keyof PtcUserSettings, string> =>
  new Map(
    ptcSettingsIssues(settings)
      .filter(({ field }) => field === 'scriptPersistence')
      .map(({ code }) => ['scriptPersistence' as const, issueMessages[code]] as const),
  )

const isRevisionConflict = (error: unknown): boolean => {
  const raw = error instanceof Error ? error.message : ''
  const message = ipcErrorMessage(error, '')
  return /RevisionConflict|Revision conflict/iu.test(raw) || /(?:插件)?设置已变化.*刷新/iu.test(message)
}

/** Synchronize PTC setting drafts with the plugin bridge and save validated values. */
export const usePtcSettingsController = (bridge: BuiltinPluginBridge): PtcSettingsController => {
  const [state, setState] = useState<{ revision: number; value: PtcUserSettings } | null>(null)
  const scope = useLocalView((view) => view.snapshot)
  const draft = ptcDrafts.useDraft(scope, 'ptc', { config: state?.value ?? defaultPtcUserSettings(), revision: state?.revision ?? 0 })
  const { config } = draft.value
  const setConfig = (update: PtcUserSettings | ((config: PtcUserSettings) => PtcUserSettings)): void =>
    draft.change((current) => ({ config: typeof update === 'function' ? update(current.config) : update }))
  const [conflictError, setConflictError] = useState(false)
  const [latestLoaded, setLatestLoaded] = useState(false)
  const pendingRead = useRef<'discard' | 'rebase' | null>(null)
  const conflict = conflictError || (draft.edited && !!state && draft.value.revision !== state.revision)
  const [saving, setSaving] = useState(false)
  const reading = useSetting(
    bridge,
    'ptc',
    (saved: { revision: number; value: PtcUserSettings }): void => {
      setState({ revision: saved.revision, value: ptcUserSettings(saved.value) })
      setLatestLoaded(true)
      const intent = pendingRead.current
      if (!intent) return
      pendingRead.current = null
      if (intent === 'discard') {
        setConflictError(false)
        draft.reset()
      } else {
        setConflictError(false)
        draft.change({ revision: saved.revision })
      }
    },
    'Node 程序设置读取失败',
  )
  const resolved = resolvePtcSettings(config)
  const valid = isValidPtcSettings(resolved)
  const errors = buildPtcErrors(resolved)
  const reload = (): void => {
    if (conflict) {
      pendingRead.current = 'discard'
      reading.reload()
      return
    }
    reading.reload()
  }
  const rebase = (): void => {
    if (!state || saving || reading.loading) return
    if (!latestLoaded) {
      pendingRead.current = 'rebase'
      reading.reload()
      return
    }
    draft.change({ revision: state.revision })
    setConflictError(false)
    setLatestLoaded(false)
  }
  const save = async (): Promise<void> => {
    if (!state || !valid || conflict || saving || reading.loading) return
    setSaving(true)
    const outcome = await settleAsync(() => bridge.writeSetting('ptc', draft.value.revision, config))
    if (outcome.ok) {
      setState({ revision: outcome.value.revision, value: ptcUserSettings(outcome.value.value) })
      setConflictError(false)
      setLatestLoaded(false)
      draft.reset(draft.value)
      toast.success('Node 程序设置已保存。', { id: 'ptc-settings-save' })
    } else if (isRevisionConflict(outcome.error)) {
      setConflictError(true)
      setLatestLoaded(false)
      pendingRead.current = null
      reading.reload()
      toast.error(`保存冲突，正在重新读取最新设置，请确认后重新保存。${ipcErrorMessage(outcome.error, '')}`, { id: 'ptc-settings-save' })
    } else {
      toast.error(`Node 程序设置未保存：${ipcErrorMessage(outcome.error, '请重试。')}`, { id: 'ptc-settings-save' })
    }
    setSaving(false)
  }
  return { draft, state, config, setConfig, conflict, rebase, reload, saving, reading, valid, errors, save }
}
