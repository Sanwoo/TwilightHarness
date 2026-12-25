/**
 * Module: renderer/settings/ptc-settings-state
 * Responsibility: PTC user setting draft, validation, read synchronization and save controller.
 * Boundary: owns plugin bridge reads/writes and draft conflict checks; controls live in ptc-settings-parts.
 */
import { useState } from 'react'
import type { PtcUserSettings } from '@workspace/shared/capabilities'
import { defaultPtcUserSettings, isValidPtcSettings, ptcSettingsIssues, ptcUserSettings, resolvePtcSettings, type PtcSettings, type PtcSettingsIssue } from '@workspace/shared/capabilities'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'
import { useSetting } from './use-setting.ts'
import { createSessionDraft, type Draft } from '../app/session-draft.ts'
import { useLocalView } from '../app/local-state.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'

/** State, validation errors and save action for the PTC settings form. */
export interface PtcSettingsController {
  draft: Draft<{ config: PtcUserSettings; revision: number }>
  state: { revision: number; value: PtcUserSettings } | null
  config: PtcUserSettings
  setConfig: (update: PtcUserSettings | ((config: PtcUserSettings) => PtcUserSettings)) => void
  conflict: boolean
  saving: boolean
  feedback: { message: string; error: boolean } | null
  setFeedback: (value: { message: string; error: boolean } | null) => void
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

/** Synchronize PTC setting drafts with the plugin bridge and save validated values. */
export const usePtcSettingsController = (bridge: BuiltinPluginBridge): PtcSettingsController => {
  const [state, setState] = useState<{ revision: number; value: PtcUserSettings } | null>(null)
  const scope = useLocalView((view) => view.snapshot)
  const draft = ptcDrafts.useDraft(scope, 'ptc', { config: state?.value ?? defaultPtcUserSettings(), revision: state?.revision ?? 0 })
  const { config } = draft.value
  const setConfig = (update: PtcUserSettings | ((config: PtcUserSettings) => PtcUserSettings)): void =>
    draft.change((current) => ({ config: typeof update === 'function' ? update(current.config) : update }))
  const conflict = draft.edited && !!state && draft.value.revision !== state.revision
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null)
  const reading = useSetting(
    bridge,
    'ptc',
    (saved: { revision: number; value: PtcUserSettings }): void => {
      setState({ revision: saved.revision, value: ptcUserSettings(saved.value) })
    },
    'Node 程序设置读取失败。',
  )
  const resolved = resolvePtcSettings(config)
  const valid = isValidPtcSettings(resolved)
  const errors = buildPtcErrors(resolved)
  const save = async (): Promise<void> => {
    if (!state || !valid || conflict || saving || reading.loading) return
    setSaving(true)
    setFeedback(null)
    try {
      const saved = await bridge.writeSetting('ptc', draft.value.revision, config)
      setState({ revision: saved.revision, value: ptcUserSettings(saved.value) })
      draft.reset(draft.value)
      setFeedback({ message: '已保存，原保留环境已清理。', error: false })
    } catch (error: unknown) {
      setFeedback({ message: `保存未确认，请重新读取设置。${ipcErrorMessage(error, '')}`, error: true })
    } finally {
      setSaving(false)
    }
  }
  return { draft, state, config, setConfig, conflict, saving, feedback, setFeedback, reading, valid, errors, save }
}
