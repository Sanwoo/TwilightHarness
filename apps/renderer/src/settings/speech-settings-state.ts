/**
 * Module: renderer/settings/speech-settings-state
 * Responsibility: speech resource draft, conflict detection and mutation controller.
 * Boundary: owns speech IPC reads and mutations; speech settings controls live in speech-settings-parts.
 */
import { useMutation } from '@tanstack/react-query'
import { useRef, useState, type MutableRefObject } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { SpeechConfig, SpeechStatus } from '@workspace/shared/capabilities'
import { localQueries } from '../app/query-client.ts'
import { useSpeechStatus, useSpeechView } from '../workbench/conversation/speech/speech-state.ts'
import { createSessionDraft, type Draft } from '../app/session-draft.ts'
import { useLocalView } from '../app/local-state.ts'
import { desktopClient } from '../app/clients/settings.ts'

/** Speech resource status, editable draft and mutation callbacks for the settings panel. */
export interface SpeechSettingsController {
  status: SpeechStatus | null
  error: string
  message: string
  setMessage: (message: string) => void
  draft: Draft<{ revision: number; config: SpeechConfig }>
  config: SpeechConfig
  conflict: boolean
  setConfig: (config: SpeechConfig) => void
  cancelledRef: MutableRefObject<boolean>
  run: (action: () => Promise<unknown>) => void
  busy: boolean
  preparing: boolean
  save: () => Promise<void>
}

const speechDrafts = createSessionDraft<{ revision: number; config: SpeechConfig }>()

const phaseLabels: Record<SpeechStatus['phase'], string> = {
  unprepared: '尚未准备',
  checking: '正在校验模型',
  downloading: '正在下载模型',
  standby: '已就绪',
  failed: '准备失败',
  cancelled: '准备已取消',
  unsupported: '当前系统不可用',
}

/** Short status line shared by the local resources entry and the speech detail header. */
export const speechStatusSummary = (status: SpeechStatus | null): string => {
  if (!status) return '正在读取语音资源…'
  const phase = phaseLabels[status.phase]
  if (status.phase === 'unprepared') return `${phase} · 首次下载约 230 MiB`
  const worker = status.worker === 'loading' ? '模型加载中' : status.worker === 'ready' ? '模型已唤醒' : null
  return worker ? `${phase} · ${worker}` : phase
}

/** Synchronize speech resource drafts with the shared status store and configure/prepare operations. */
export const useSpeechSettingsController = (): SpeechSettingsController => {
  useSpeechStatus()
  const { status, error } = useSpeechView(useShallow((state) => ({ status: state.status, error: state.error })))
  const [message, setMessage] = useState('')
  const scope = useLocalView((state) => state.snapshot)
  const draft = speechDrafts.useDraft(scope, 'speech', { revision: status?.revision ?? -1, config: status?.config ?? { source: 'huggingface', offlineDirectory: '', language: 'auto' } })
  const { config } = draft.value
  const conflict = draft.edited && !!status && draft.value.revision !== status.revision
  const setConfig = (config: SpeechConfig): void => draft.change({ config })
  const cancelledRef = useRef(false)
  const { isPending: busy, mutate: run } = useMutation(
    {
      mutationFn: (action: () => Promise<unknown>): Promise<unknown> => action(),
      onMutate: (): void => setMessage(''),
      onError: (error: unknown): void => setMessage(error instanceof Error ? error.message : '语音操作失败，请重试。'),
      retry: false,
      networkMode: 'always',
    },
    localQueries,
  )
  const preparing = busy || status?.phase === 'downloading' || status?.phase === 'checking'
  const save = async (): Promise<void> => {
    await desktopClient.configureSpeech({ expectedRevision: draft.value.revision, config })
    draft.reset(draft.value)
  }
  return { status, error, message, setMessage, draft, config, conflict, setConfig, cancelledRef, run, busy, preparing, save }
}
