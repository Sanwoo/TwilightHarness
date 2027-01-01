import type { ChatScope } from '@workspace/shared/sessions'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog'
import { Mic, Settings2, Square, X } from 'lucide-react'
import { TooltipHint } from '@workspace/ui/composites/tooltip-hint'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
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

const SpeechSettingsDialog = ({ open, onOpenChange, onCloseAutoFocus }: { open: boolean; onOpenChange: (open: boolean) => void; onCloseAutoFocus: (event: Event) => void }): ReactElement => (
  <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="max-h-[85vh] overflow-auto" onCloseAutoFocus={onCloseAutoFocus}>
      <DialogHeader className="sr-only">
        <DialogTitle>本地语音输入</DialogTitle>
        <DialogDescription>在本机录音，将识别结果写入草稿后发送</DialogDescription>
      </DialogHeader>
      <SpeechSettings />
    </DialogContent>
  </Dialog>
)

type SpeechView = ReturnType<typeof useSpeechView.getState>
type PendingTranscript = SpeechView['pending'][number]

interface SpeechController {
  view: SpeechView
  disabled: boolean
  pending: PendingTranscript[]
  settings: boolean
  setSettings: (open: boolean) => void
  openSettings: (trigger: HTMLElement) => void
  restoreFocus: (event: Event) => void
  start: (trigger?: HTMLElement | null) => void
  stopAction: { current: () => Promise<void> }
  insert: (text: string) => boolean
}

interface FocusTargets {
  trigger: HTMLElement | null
  control: HTMLElement | null
  editor: HTMLElement | null
}

const isFocusableTarget = (element: HTMLElement | null | undefined): element is HTMLElement => {
  if (!element || !element.isConnected || element.getClientRects().length === 0 || element.closest('[inert]')) return false
  if (element instanceof HTMLButtonElement && element.disabled) return false
  return !element.classList.contains('composer-editor') || element.getAttribute('contenteditable') === 'true'
}

const SpeechContext = createContext<SpeechController | null>(null)

interface SpeechProviderProps {
  scope: ChatScope | undefined
  target: 'new-task' | 'followup'
  disabled: boolean
  maxLength: number
  children: ReactNode
}

const SpeechProviderActive = ({ scope, target, disabled, maxLength, children }: SpeechProviderProps & { scope: ChatScope }): ReactElement => {
  useSpeechStatus()
  const view = useSpeechView()
  const [settings, setSettings] = useState(false)
  const returnFocus = useRef<FocusTargets>({ trigger: null, control: null, editor: null })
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
  const rememberFocus = (target?: HTMLElement | null): void => {
    const active = target ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    if (!active || active === document.body) return
    const control = active.closest<HTMLElement>('.speech-control')
    const card = active.closest<HTMLElement>('.composer-card')
    returnFocus.current = {
      trigger: active,
      control,
      editor: card?.querySelector<HTMLElement>('.composer-editor') ?? null,
    }
  }
  const openSettings = (trigger: HTMLElement): void => {
    rememberFocus(trigger)
    setSettings(true)
  }
  const restoreFocus = (event: Event): void => {
    const { trigger, control, editor } = returnFocus.current
    returnFocus.current = { trigger: null, control: null, editor: null }
    const label = trigger?.getAttribute('aria-label')
    const replacement =
      !trigger?.isConnected && label && control?.isConnected ? ([...control.querySelectorAll<HTMLElement>('button')].find((button) => button.getAttribute('aria-label') === label) ?? null) : null
    const target = [trigger, replacement, editor].find(isFocusableTarget)
    if (!target) return
    event.preventDefault()
    target.focus({ preventScroll: true })
  }
  const start = (trigger?: HTMLElement | null): void => {
    rememberFocus(trigger)
    void startSpeechFlow({ scope, target, disabled, pendingCount: pending.length, owner: owner.current, status: useSpeechView.getState().status, maxLength, stopAction, mounted, current, setSettings })
  }
  const insert = (text: string): boolean => insertSpeechTranscript({ scope: current.current.scope, disabled: current.current.disabled, maxLength, text })
  const controller: SpeechController = { view, disabled, pending, settings, setSettings, openSettings, restoreFocus, start, stopAction, insert }
  return <SpeechContext.Provider value={controller}>{children}</SpeechContext.Provider>
}

/** Own one speech lifecycle for the composer's toolbar control and preview slots. */
export const SpeechProvider = (props: SpeechProviderProps): ReactElement => (props.scope ? <SpeechProviderActive {...props} scope={props.scope} /> : <>{props.children}</>)

/** Toolbar speech controls: microphone, stop recording and compact phase status. */
export const SpeechControl = (): ReactElement | null => {
  const speech = useContext(SpeechContext)
  if (!speech) return null
  const phase = speech.view.phase
  return (
    <div className="speech-control" data-state={phase}>
      <SpeechSettingsDialog open={speech.settings} onOpenChange={speech.setSettings} onCloseAutoFocus={speech.restoreFocus} />
      {phase === 'idle' ? (
        <TooltipHint content="语音设置">
          <Button type="button" size="icon" variant="ghost" className="speech-settings-button" aria-label="语音设置" onClick={(event): void => speech.openSettings(event.currentTarget)}>
            <Settings2 />
          </Button>
        </TooltipHint>
      ) : null}
      {phase !== 'idle' ? (
        <>
          {phase === 'recording' ? (
            <TooltipHint content="停止录音">
              <Button
                type="button"
                size="icon"
                variant="secondary"
                aria-label="停止录音"
                onClick={(): void => {
                  void speech.stopAction.current()
                }}
              >
                <Square />
              </Button>
            </TooltipHint>
          ) : (
            <span role="status" className="speech-control-status">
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
      ) : (
        <TooltipHint content="本机语音输入到草稿">
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="语音输入"
            disabled={speech.disabled || speech.pending.length >= 4 || !getDesktopBridge()}
            onClick={(event): void => speech.start(event.currentTarget)}
          >
            <Mic />
          </Button>
        </TooltipHint>
      )}
    </div>
  )
}

const SpeechPendingList = ({ pending, disabled, onInsert }: { pending: PendingTranscript[]; disabled: boolean; onInsert: (text: string) => boolean }): ReactElement => (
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

/** Above-editor speech preview for recognition results, retained transcripts and errors. */
export const SpeechPreview = (): ReactElement | null => {
  const speech = useContext(SpeechContext)
  if (!speech || (!speech.view.message && !speech.view.error && speech.pending.length === 0)) return null
  return (
    <div className="speech-preview" data-slot="speech-preview">
      {speech.view.error || speech.view.message ? (
        <p role="status" className="speech-preview-message">
          {speech.view.error || speech.view.message}
        </p>
      ) : null}
      <SpeechPendingList pending={speech.pending} disabled={speech.disabled} onInsert={speech.insert} />
    </div>
  )
}
