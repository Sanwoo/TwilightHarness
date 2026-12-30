import type { ChatScope } from '@workspace/shared/sessions'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@workspace/ui/components/dialog'
import { Mic, Square, X } from 'lucide-react'
import { TooltipHint } from '@workspace/ui/composites/tooltip-hint'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { lazyContent } from '../../../app/lazy-content.tsx'
import { getDesktopBridge } from '../../../app/clients/sessions.ts'
import { cancelSpeechCapture, currentSpeechCapture, discardSpeechTranscript, useSpeechStatus, useSpeechView } from './speech-state.ts'
import { insertSpeechTranscript, startSpeechFlow } from './speech-input-actions.ts'

const SpeechSettings = lazyContent(async () => ({ default: (await import('../../../settings/speech-settings.tsx')).SpeechSettings }), '语音设置', {
  fallback: (
    <div role="status" aria-label="正在载入语音设置…" aria-busy="true" className="flex flex-col gap-4">
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
    </div>
  ),
})

const SpeechSettingsDialog = ({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }): ReactElement => (
  <Dialog open={open} onOpenChange={onOpenChange}>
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
)

interface SpeechActionControlsProps {
  active: boolean
  phase: ReturnType<typeof useSpeechView.getState>['phase']
  disabled: boolean
  pendingCount: number
  settings: boolean
  onSettingsChange: (open: boolean) => void
  onStart: () => void
  stopAction: { current: () => Promise<void> }
}

const SpeechActionControls = ({ active, phase, disabled, pendingCount, settings, onSettingsChange, onStart, stopAction }: SpeechActionControlsProps): ReactElement => (
  <div className="flex items-center gap-1">
    {!active ? (
      <TooltipHint content="本机语音输入到草稿">
        <Button type="button" size="icon" variant="ghost" aria-label="语音输入" disabled={disabled || pendingCount >= 4 || !getDesktopBridge()} onClick={onStart}>
          <Mic />
        </Button>
      </TooltipHint>
    ) : (
      <>
        {phase === 'recording' ? (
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
            {phase === 'requesting' ? '等待麦克风' : phase === 'cancelling' ? '正在取消' : '正在转写'}
          </span>
        )}
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label="取消语音"
          disabled={phase === 'cancelling'}
          onClick={(): void => {
            void cancelSpeechCapture()
          }}
        >
          <X />
        </Button>
      </>
    )}
    <SpeechSettingsDialog open={settings} onOpenChange={onSettingsChange} />
  </div>
)

const SpeechPendingList = ({
  pending,
  disabled,
  onInsert,
}: {
  pending: ReturnType<typeof useSpeechView.getState>['pending']
  disabled: boolean
  onInsert: (text: string) => boolean
}): ReactElement => (
  <>
    {pending.map((item) => (
      <div key={item.id} className="speech-result">
        <p className="max-h-28 overflow-auto text-sm whitespace-pre-wrap">{item.text}</p>
        <Button
          type="button"
          size="sm"
          disabled={disabled}
          onClick={(): void => {
            if (onInsert(item.text)) discardSpeechTranscript(item.id)
          }}
        >
          插入当前草稿
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={(): void => discardSpeechTranscript(item.id)}>
          丢弃结果
        </Button>
      </div>
    ))}
  </>
)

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
  const stopAction = useRef<() => Promise<void>>(async (): Promise<void> => {})
  const active = view.phase !== 'idle'
  const start = (): void => {
    void startSpeechFlow({ scope, target, disabled, pendingCount: pending.length, owner: owner.current, status: view.status, maxLength, stopAction, mounted, current, setSettings })
  }
  const insert = (text: string): boolean => insertSpeechTranscript({ scope: current.current.scope, disabled: current.current.disabled, maxLength, text })
  return (
    <div className="speech-input" data-slot="speech-input" data-expanded={active || !!view.message || !!view.error || pending.length > 0}>
      <SpeechActionControls
        active={active}
        phase={view.phase}
        disabled={disabled}
        pendingCount={pending.length}
        settings={settings}
        onSettingsChange={setSettings}
        onStart={start}
        stopAction={stopAction}
      />
      {view.message || view.error ? (
        <p role="status" className="text-muted-foreground text-xs">
          {view.error || view.message}
        </p>
      ) : null}
      <SpeechPendingList pending={pending} disabled={disabled} onInsert={insert} />
    </div>
  )
}
