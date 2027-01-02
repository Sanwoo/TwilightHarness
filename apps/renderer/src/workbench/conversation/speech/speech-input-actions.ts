/**
 * Module: renderer/workbench/conversation/speech/speech-input-actions
 * Responsibility: insert retained speech transcripts and run the local capture/transcribe lifecycle.
 * Boundary: writes only the current draft; main owns permissions, audio capture and transcription resources.
 */
import { type ChatScope, chatText, parseChatDocument } from '@workspace/shared/sessions'
import type { SpeechStatus } from '@workspace/shared/capabilities'
import { useLocalView } from '../../../app/local-state.ts'
import { workbenchNavigation } from '../../workbench-state.ts'
import { changeStructuredDraft, currentStructuredDraft, currentStructuredDraftIdentity } from '../editor/structured-drafts.ts'
import { desktopClient } from '../../../app/clients/sessions.ts'
import { ipcErrorMessage } from '../../../app/ipc-error.ts'
import { beginSpeechCapture, currentSpeechCapture, releaseSpeechCapture, retainSpeechTranscript, useSpeechView } from './speech-state.ts'

interface SpeechTargetSnapshot {
  scope: ChatScope
  target: 'new-task' | 'followup'
  disabled: boolean
}

type SpeechCaptureEntry = ReturnType<typeof beginSpeechCapture>

/** Append recognized text to the current draft after parse and length validation, preserving the failure message. */
export const insertSpeechTranscript = ({ scope, disabled, maxLength, text }: { scope: ChatScope; disabled: boolean; maxLength: number; text: string }): boolean => {
  const document = currentStructuredDraft(scope)
  if (!document || disabled) return false
  const next = { ...document, parts: [...document.parts, { kind: 'text' as const, text: `${chatText(document) ? '\n' : ''}${text}` }] }
  try {
    parseChatDocument(next)
    if (chatText(next).length > maxLength) throw new Error('limit')
    changeStructuredDraft(scope, next)
    useSpeechView.setState({ message: '已插入草稿，点击发送后才会提交。' })
    return true
  } catch {
    useSpeechView.setState({ message: `插入后超过输入限额（${maxLength} 字），请先缩短草稿。` })
    return false
  }
}

const prepareSpeechStatus = async (entry: SpeechCaptureEntry, setSettings: (open: boolean) => void): Promise<SpeechStatus | null> => {
  useSpeechView.setState({ message: '正在检查本地语音资源…' })
  const status = await desktopClient.inspectSpeech()
  if (entry.cancelled) return null
  if (status.phase === 'standby') return status
  releaseSpeechCapture(entry)
  useSpeechView.setState({ phase: 'idle', status, message: '' })
  setSettings(true)
  return null
}

const currentScopeMatches = (scope: ChatScope): boolean => {
  const local = useLocalView.getState().snapshot
  return local?.scopeId === scope.scopeId && local.generation === scope.generation
}

const canInsertTranscript = ({
  mounted,
  origin,
  current,
  navigation,
  scope,
  draftIdentity,
}: {
  mounted: { current: boolean }
  origin: string
  current: { current: SpeechTargetSnapshot }
  navigation: ReturnType<typeof workbenchNavigation>
  scope: ChatScope
  draftIdentity: string
}): boolean =>
  mounted.current && origin === JSON.stringify([current.current.scope, current.current.target]) && navigation === workbenchNavigation() && currentStructuredDraftIdentity(scope) === draftIdentity

interface FinishSpeechCapture {
  entry: SpeechCaptureEntry
  scope: ChatScope
  origin: string
  navigation: ReturnType<typeof workbenchNavigation>
  draftIdentity: string
  language: SpeechStatus['config']['language']
  maxLength: number
  mounted: { current: boolean }
  current: { current: SpeechTargetSnapshot }
}

const finishSpeechCapture = async ({ entry, scope, origin, navigation, draftIdentity, language, maxLength, mounted, current }: FinishSpeechCapture): Promise<void> => {
  if (entry.cancelled || useSpeechView.getState().phase !== 'recording') return
  useSpeechView.setState({ phase: 'transcribing', message: '正在本机转写…可继续编辑草稿。' })
  try {
    const audio = await entry.recording.finish()
    await entry.wake
    if (entry.cancelled) return
    const result = await desktopClient.transcribeSpeech({ ...scope, id: entry.taskId, audio, language })
    if (entry.cancelled) return
    if (!currentScopeMatches(scope)) return
    if (!result.text.trim()) {
      useSpeechView.setState({ message: '没有识别到文字，请靠近麦克风重新录音。' })
      return
    }
    const canInsert = canInsertTranscript({ mounted, origin, current, navigation, scope, draftIdentity })
    if (canInsert && insertSpeechTranscript({ scope: current.current.scope, disabled: current.current.disabled, maxLength, text: result.text })) return
    retainSpeechTranscript({ id: entry.taskId, scope, text: result.text })
    useSpeechView.setState({ message: '草稿或会话已变化，转写结果已保留。可显式插入当前草稿。' })
  } catch (error: unknown) {
    if (!entry.cancelled) useSpeechView.setState({ status: null, message: ipcErrorMessage(error, '本地语音转写失败，请在语音设置中重试准备。') })
  } finally {
    releaseSpeechCapture(entry)
    if (!entry.cancelled) useSpeechView.setState({ phase: 'idle' })
  }
}

const speechStartErrorMessage = (error: unknown): string => {
  if (error instanceof DOMException && error.name === 'NotAllowedError') return '麦克风许可被拒绝。请在系统隐私设置中允许麦克风后重试。'
  return ipcErrorMessage(error, '无法开启麦克风，请检查系统权限与设备后重试。')
}

interface SpeechStartFlow {
  scope: ChatScope
  target: 'new-task' | 'followup'
  disabled: boolean
  pendingCount: number
  owner: object
  status: SpeechStatus | null
  maxLength: number
  stopAction: { current: () => Promise<void> }
  mounted: { current: boolean }
  current: { current: SpeechTargetSnapshot }
  setSettings: (open: boolean) => void
}

/** Start one capture, inspect standby resources when needed and attach wake so Stop only owns transcription. */
export const startSpeechFlow = async (flow: SpeechStartFlow): Promise<void> => {
  const { scope, target, disabled, pendingCount, owner, maxLength, stopAction, mounted, current, setSettings } = flow
  if (currentSpeechCapture() || disabled || pendingCount >= 4) return
  const draftIdentity = currentStructuredDraftIdentity(scope)
  if (!draftIdentity) return
  const navigation = workbenchNavigation()
  const origin = JSON.stringify([scope, target])
  const entry = beginSpeechCapture(scope, owner)
  useSpeechView.setState({ phase: 'requesting', error: '', message: '等待麦克风许可…' })
  try {
    const status = flow.status?.phase === 'standby' ? flow.status : await prepareSpeechStatus(entry, setSettings)
    if (!status) return
    const stop = async (): Promise<void> => finishSpeechCapture({ entry, scope, origin, navigation, draftIdentity, language: status.config.language, maxLength, mounted, current })
    stopAction.current = stop
    await entry.recording.start((): void => {
      void stop()
    })
    if (entry.cancelled) return
    useSpeechView.setState({ phase: 'recording', message: '正在录音，最多 60 秒。停止后转写到草稿。' })
    entry.wake = desktopClient.wakeSpeech({ ...scope, id: entry.wakeId })
    // Attach immediately; permission and native startup are independent of the eventual Stop click.
    void entry.wake.catch((error: unknown): void => {
      if (!entry.cancelled) useSpeechView.setState({ status: null, message: `语音模型加载失败：${ipcErrorMessage(error, '请在语音设置中重试准备。')}` })
    })
  } catch (error: unknown) {
    await entry.recording.dispose()
    releaseSpeechCapture(entry)
    if (!entry.cancelled) useSpeechView.setState({ phase: 'idle', status: null, message: speechStartErrorMessage(error) })
  }
}
