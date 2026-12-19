/**
 * Module: renderer/settings/ptc-settings-state
 * Responsibility: PTC settings draft, schema validation, read synchronization and save controller.
 * Boundary: owns plugin bridge reads/writes and draft conflict checks; controls live in ptc-settings-parts.
 */
import { useState } from 'react'
import type { PtcSettings } from '@workspace/shared/capabilities'
import { defaultPtcSettings, isValidPtcSettings, PtcSettingsSchema, ptcSettingsIssues, type PtcSettingsIssue } from '@workspace/shared/capabilities'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'
import { useSetting } from './use-setting.ts'
import { createSessionDraft, type Draft } from '../app/session-draft.ts'
import { useLocalView } from '../app/local-state.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'

/** Numeric PTC limit fields in display order. */
export const ptcLimitFields = [
  { key: 'timeoutMs', label: '默认执行时限（毫秒）' },
  { key: 'maxTimeoutMs', label: '最大执行时限（毫秒）' },
  { key: 'maxOutputBytes', label: '输出上限（字节）' },
  { key: 'maxMessageBytes', label: '控制消息上限（字节）' },
  { key: 'maxPendingCalls', label: '待处理工具调用上限' },
  { key: 'maxOldGenerationSizeMb', label: 'Node 堆上限（MiB）' },
] as const

/** State, validation errors and save action for the PTC settings form. */
export interface PtcSettingsController {
  draft: Draft<{ config: PtcSettings; revision: number }>
  state: { revision: number; value: PtcSettings } | null
  config: PtcSettings
  setConfig: (update: PtcSettings | ((config: PtcSettings) => PtcSettings)) => void
  conflict: boolean
  saving: boolean
  feedback: { message: string; error: boolean } | null
  setFeedback: (value: { message: string; error: boolean } | null) => void
  limitsOpen: boolean
  setLimitsOpen: (open: boolean) => void
  reading: { error: string; loading: boolean; reload: () => void }
  valid: boolean
  errors: Map<keyof PtcSettings, string>
  save: () => Promise<void>
}

const ptcDrafts = createSessionDraft<{ config: PtcSettings; revision: number }>()

const issueMessages = {
  'script-mode': '保留 Script 变量仅适用于 Script 语法。',
  'timeout-limit': '默认执行时限不能超过最大执行时限。',
  'message-envelope': '控制消息上限至少需要容纳输出上限和 16384 字节的消息封装。',
} satisfies Record<PtcSettingsIssue['code'], string>

const buildPtcErrors = (config: PtcSettings): Map<keyof PtcSettings, string> => {
  const errors = new Map<keyof PtcSettings, string>(ptcSettingsIssues(config).map(({ field, code }) => [field, issueMessages[code]]))
  ptcLimitFields.forEach(({ key }) => {
    const { minimum, maximum } = PtcSettingsSchema.properties[key]
    if (!Number.isInteger(config[key]) || config[key] < minimum || config[key] > maximum) errors.set(key, `请输入 ${minimum}–${maximum} 之间的整数。`)
  })
  return errors
}

/** Synchronize PTC setting drafts with the plugin bridge and save validated values. */
export const usePtcSettingsController = (bridge: BuiltinPluginBridge): PtcSettingsController => {
  const [state, setState] = useState<{ revision: number; value: PtcSettings } | null>(null)
  const scope = useLocalView((view) => view.snapshot)
  const draft = ptcDrafts.useDraft(scope, 'ptc', { config: state?.value ?? defaultPtcSettings(), revision: state?.revision ?? 0 })
  const { config } = draft.value
  const setConfig = (update: PtcSettings | ((config: PtcSettings) => PtcSettings)): void => draft.change((current) => ({ config: typeof update === 'function' ? update(current.config) : update }))
  const conflict = draft.edited && !!state && draft.value.revision !== state.revision
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null)
  const [limitsOpen, setLimitsOpen] = useState(false)
  const reading = useSetting(
    bridge,
    'ptc',
    (saved: { revision: number; value: PtcSettings }): void => {
      setState(saved)
    },
    'Node 程序设置读取失败。',
  )
  const valid = isValidPtcSettings(config)
  const errors = buildPtcErrors(config)
  const save = async (): Promise<void> => {
    if (!state || !valid || conflict || saving || reading.loading) return
    setSaving(true)
    setFeedback(null)
    try {
      const saved = await bridge.writeSetting('ptc', draft.value.revision, config)
      setState(saved)
      draft.reset(draft.value)
      setFeedback({ message: '已保存，原保留环境已清理。', error: false })
    } catch (error: unknown) {
      setFeedback({ message: `保存未确认，请重新读取设置。${ipcErrorMessage(error, '')}`, error: true })
    } finally {
      setSaving(false)
    }
  }
  return { draft, state, config, setConfig, conflict, saving, feedback, setFeedback, limitsOpen, setLimitsOpen, reading, valid, errors, save }
}
