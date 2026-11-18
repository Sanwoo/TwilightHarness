import type { ChatScope } from '@workspace/shared'
import { chatText, parseChatDocument } from '@workspace/shared/sessions'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@workspace/ui/components/dialog'
import { Mic, Square, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { useLocalView } from '../../../app/local-state.ts'
import { workbenchNavigation } from '../../workbench-state.ts'
import { changeStructuredDraft, currentStructuredDraft } from '../editor/structured-drafts.ts'
import { lazyContent } from '../../../app/content-boundary.tsx'

const SpeechSettings = lazyContent(async () => ({ default: (await import('../../../settings/speech-settings.tsx')).SpeechSettings }), '语音设置')
import { beginSpeechCapture, cancelSpeechCapture, currentSpeechCapture, discardSpeechTranscript, releaseSpeechCapture, retainSpeechTranscript, useSpeechStatus, useSpeechView } from './speech-state.ts'

/** A static input slot appends to one retained draft; no submission or model API is involved. */
export const SpeechInput = ({ scope, target, disabled, maxLength }: { scope: ChatScope; target: 'new-task' | 'followup'; disabled: boolean; maxLength: number }): ReactElement => {
  useSpeechStatus()
  const view = useSpeechView()
  const [settings, setSettings] = useState(false)
  const owner = useRef({})
  const mounted = useRef(false)
  const current = useRef({ scope, target, disabled })
  useLayoutEffect((): void => {
    current.current = { scope, target, disabled }
  })
  useEffect((): (() => void) => {
    mounted.current = true
    const identity = owner.current
    return (): void => {
      mounted.current = false
      const capture = currentSpeechCapture()
      if (capture?.owner === identity && ['recording', 'requesting'].includes(useSpeechView.getState().phase)) void cancelSpeechCapture()
    }
  }, [])
  const pending = view.pending.filter((item) => item.scope.scopeId === scope.scopeId && item.scope.generation === scope.generation)
  const insert = (text: string): boolean => {
    const document = currentStructuredDraft(current.current.scope)
    if (!document || current.current.disabled) return false
    const next = { ...document, parts: [...document.parts, { kind: 'text' as const, text: `${chatText(document) ? '\n' : ''}${text}` }] }
    try {
      parseChatDocument(next)
      if (chatText(next).length > maxLength) throw new Error('limit')
      changeStructuredDraft(current.current.scope, next)
      useSpeechView.setState({ message: '已插入草稿，点击发送后才会提交。' })
      return true
    } catch {
      useSpeechView.setState({ message: `插入后超过输入限额（${maxLength} 字），请先缩短草稿。` })
      return false
    }
  }
  const start = async (): Promise<void> => {
    if (currentSpeechCapture() || disabled || pending.length >= 4) return
    let status = view.status
    const original = currentStructuredDraft(scope)
    if (!original) return
    const version = original.submissionId
    const navigation = workbenchNavigation()
    const origin = JSON.stringify([scope, target])
    const entry = beginSpeechCapture(scope, owner.current)
    useSpeechView.setState({ phase: 'requesting', error: '', message: '等待麦克风许可…' })
    const stop = async (): Promise<void> => {
      if (entry.cancelled || useSpeechView.getState().phase !== 'recording') return
      useSpeechView.setState({ phase: 'transcribing', message: '正在本机转写…可继续编辑草稿。' })
      try {
        const audio = await entry.recording.finish()
        await entry.wake
        if (entry.cancelled) return
        const result = await window.harness!.transcribeSpeech({ ...scope, id: entry.taskId, audio, language: status!.config.language })
        if (entry.cancelled) return
        const local = useLocalView.getState().snapshot
        if (local?.scopeId !== scope.scopeId || local.generation !== scope.generation) return
        if (!result.text.trim()) {
          useSpeechView.setState({ message: '没有识别到文字，请靠近麦克风重新录音。' })
          return
        }
        if (
          mounted.current &&
          origin === JSON.stringify([current.current.scope, current.current.target]) &&
          navigation === workbenchNavigation() &&
          currentStructuredDraft(scope)?.submissionId === version &&
          insert(result.text)
        )
          return
        retainSpeechTranscript({ id: entry.taskId, scope, text: result.text })
        useSpeechView.setState({ message: '草稿或会话已变化，转写结果已保留。可显式插入当前草稿。' })
      } catch (error: unknown) {
        if (!entry.cancelled) useSpeechView.setState({ message: error instanceof Error ? error.message : '本地模型转写失败，请在语音设置中重试准备。' })
      } finally {
        releaseSpeechCapture(entry)
        if (!entry.cancelled) useSpeechView.setState({ phase: 'idle' })
      }
    }
    stopAction.current = stop
    try {
      if (status?.phase !== 'standby') {
        useSpeechView.setState({ message: '正在检查本地语音资源…' })
        status = await window.harness!.inspectSpeech()
        if (entry.cancelled) return
        if (status.phase !== 'standby') {
          releaseSpeechCapture(entry)
          useSpeechView.setState({ phase: 'idle', status, message: '' })
          setSettings(true)
          return
        }
      }
      await entry.recording.start((): void => {
        void stop()
      })
      if (entry.cancelled) return
      useSpeechView.setState({ phase: 'recording', message: '正在录音，最多 60 秒。停止后转写到草稿。' })
      entry.wake = window.harness!.wakeSpeech({ ...scope, id: entry.wakeId })
      // Attach immediately; permission and native startup are independent of the eventual Stop click.
      void entry.wake.catch((error: unknown): void => {
        if (!entry.cancelled) useSpeechView.setState({ message: `模型加载失败：${error instanceof Error ? error.message : '请重试准备'}` })
      })
    } catch (error: unknown) {
      await entry.recording.dispose()
      releaseSpeechCapture(entry)
      if (!entry.cancelled)
        useSpeechView.setState({
          phase: 'idle',
          message:
            error instanceof DOMException && error.name === 'NotAllowedError'
              ? '麦克风许可被拒绝。请在系统隐私设置中允许麦克风后重试。'
              : error instanceof Error
                ? error.message
                : '无法开启麦克风，请检查设备后重试。',
        })
    }
  }
  const stopAction = useRef<() => Promise<void>>(async (): Promise<void> => {})
  const active = view.phase !== 'idle'
  return (
    <div className="speech-input" data-slot="speech-input" data-expanded={active || !!view.message || !!view.error || pending.length > 0}>
      <div className="flex items-center gap-1">
        {!active ? (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="语音输入"
            title="本机语音输入到草稿"
            disabled={disabled || pending.length >= 4 || !window.harness}
            onClick={(): void => {
              void start()
            }}
          >
            <Mic />
          </Button>
        ) : (
          <>
            {view.phase === 'recording' ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={(): void => {
                  void stopAction.current()
                }}
              >
                <Square />
                停止录音
              </Button>
            ) : (
              <span role="status" className="text-xs">
                {view.phase === 'requesting' ? '等待麦克风' : view.phase === 'cancelling' ? '正在取消' : '正在转写'}
              </span>
            )}
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="取消语音"
              disabled={view.phase === 'cancelling'}
              onClick={(): void => {
                void cancelSpeechCapture()
              }}
            >
              <X />
            </Button>
          </>
        )}
        <Dialog open={settings} onOpenChange={setSettings}>
          <DialogTrigger asChild>
            <Button type="button" size="sm" variant="ghost">
              语音设置
            </Button>
          </DialogTrigger>
          <DialogContent className="max-h-[85vh] overflow-auto">
            <DialogHeader className="sr-only">
              <DialogTitle>本地语音输入</DialogTitle>
              <DialogDescription>在本机录音，将识别结果写入草稿后发送</DialogDescription>
            </DialogHeader>
            <SpeechSettings />
          </DialogContent>
        </Dialog>
      </div>
      {view.message || view.error ? (
        <p role="status" className="text-muted-foreground text-xs">
          {view.error || view.message}
        </p>
      ) : null}
      {pending.map((item) => (
        <div key={item.id} className="speech-result">
          <p className="max-h-28 overflow-auto text-sm whitespace-pre-wrap">{item.text}</p>
          <Button
            type="button"
            size="sm"
            disabled={disabled}
            onClick={(): void => {
              if (insert(item.text)) discardSpeechTranscript(item.id)
            }}
          >
            插入当前草稿
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={(): void => discardSpeechTranscript(item.id)}>
            丢弃结果
          </Button>
        </div>
      ))}
    </div>
  )
}
