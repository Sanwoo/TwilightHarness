import { useEffect } from 'react'
import { create } from 'zustand'
import type { ChatScope } from '@workspace/shared/sessions'
import type { SpeechStatus } from '@workspace/shared/capabilities'
import { toast } from 'sonner'
import { SpeechRecording } from './speech-recording.ts'
import { desktopClient, getDesktopBridge } from '../../../app/clients/sessions.ts'
import { ipcErrorMessage } from '../../../app/ipc-error.ts'

interface PendingTranscript {
  id: string
  scope: ChatScope
  text: string
}
interface SpeechView {
  status: SpeechStatus | null
  error: string
  phase: 'idle' | 'requesting' | 'recording' | 'transcribing' | 'cancelling'
  message: string
  pending: PendingTranscript[]
}
export const useSpeechView = create<SpeechView>()(() => ({ status: null, error: '', phase: 'idle', message: '', pending: [] }))
let statusUsers = 0
let statusOff: (() => void) | undefined
let statusEpoch = 0
const attachSpeechStatus = (bridge: NonNullable<ReturnType<typeof getDesktopBridge>>): (() => void) => {
  statusUsers++
  if (!statusOff) {
    const epoch = ++statusEpoch
    let updated = false
    statusOff = bridge.onSpeechChanged((status): void => {
      updated = true
      useSpeechView.setState({ status, error: '' })
    })
    void bridge.getSpeechStatus().then(
      (status): void => {
        if (epoch === statusEpoch && !updated) useSpeechView.setState({ status, error: '' })
      },
      (error: unknown): void => {
        if (epoch === statusEpoch && !updated) useSpeechView.setState({ error: ipcErrorMessage(error, '语音资源状态读取失败，请刷新后重试。') })
      },
    )
  }
  return (): void => {
    if (--statusUsers === 0) {
      statusEpoch++
      statusOff?.()
      statusOff = undefined
    }
  }
}
export const useSpeechStatus = (): void => {
  useEffect((): (() => void) | undefined => {
    const bridge = getDesktopBridge()
    if (!bridge) return
    return attachSpeechStatus(bridge)
  }, [])
}

let capture: { recording: SpeechRecording; scope: ChatScope; wakeId: string; taskId: string; cancelled: boolean; wake: Promise<void>; owner: object } | undefined
export const currentSpeechCapture = (): typeof capture => capture
export const beginSpeechCapture = (scope: ChatScope, owner: object): NonNullable<typeof capture> => {
  const recording = new SpeechRecording()
  const entry = { recording, scope, owner, wakeId: crypto.randomUUID(), taskId: crypto.randomUUID(), cancelled: false, wake: Promise.resolve() }
  capture = entry
  return entry
}
export const releaseSpeechCapture = (entry: NonNullable<typeof capture>): void => {
  if (capture === entry) capture = undefined
}
export const cancelSpeechCapture = async (): Promise<void> => {
  const entry = capture
  if (!entry || entry.cancelled) return
  entry.cancelled = true
  useSpeechView.setState({ phase: 'cancelling', message: '正在取消语音…' })
  await entry.recording.dispose()
  try {
    await Promise.all([desktopClient.cancelSpeech({ ...entry.scope, id: entry.wakeId }), desktopClient.cancelSpeech({ ...entry.scope, id: entry.taskId })])
  } catch (error: unknown) {
    toast.error(ipcErrorMessage(error, '取消确认失败，请退出应用以关闭本地语音进程。'), { id: 'speech-capture-cancel' })
  } finally {
    releaseSpeechCapture(entry)
    useSpeechView.setState({ phase: 'idle', message: '语音已取消。' })
  }
}
export const retainSpeechTranscript = (entry: PendingTranscript): void => {
  useSpeechView.setState((state) => ({ pending: [...state.pending, entry] }))
}
export const discardSpeechTranscript = (id: string): void => {
  useSpeechView.setState((state) => ({ pending: state.pending.filter((item) => item.id !== id) }))
}

window.addEventListener('pagehide', (): void => {
  void cancelSpeechCapture()
})
