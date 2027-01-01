import { ComposerCard } from './editor/composer-editor.tsx'
import { chatText } from '@workspace/shared/sessions'
import { SpeechControl, SpeechPreview, SpeechProvider } from './speech/speech-input.tsx'
import { useId, type ReactElement, type ReactNode } from 'react'
import { ArrowUp, LoaderCircle } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { TooltipHint } from '@workspace/ui/composites/tooltip-hint'

import { type ChatInputProps } from './editor/chat-input.tsx'

interface ComposerProps extends Pick<ChatInputProps, 'document' | 'onDocumentChange' | 'scope' | 'onFiles' | 'onReference' | 'onAttach'> {
  submitLabel?: string | undefined
  onSubmit: () => void
  disabled?: boolean | undefined
  busy?: boolean | undefined
  toolbar?: ReactNode | undefined
  attachments?: ReactNode | undefined
  aboveEditor?: ReactNode | undefined
  children?: ReactNode | undefined
}

const TaskComposerTrailing = ({ label, busy, disabled }: { label: string; busy: boolean; disabled: boolean }): ReactElement => (
  <>
    <SpeechControl />
    <TooltipHint content="Enter 发送 · Shift + Enter 换行">
      <Button className="composer-submit-button" type="submit" size="icon" aria-label={label} disabled={disabled}>
        {busy ? <LoaderCircle className="motion-safe:animate-spin" /> : <ArrowUp />}
      </Button>
    </TooltipHint>
  </>
)

/** Compose a task with accessible controls; the caller owns execution consent and model readiness. */
export const TaskComposer = (props: ComposerProps): ReactElement => {
  const { document, onDocumentChange, onSubmit, children, toolbar, attachments, aboveEditor, scope, onFiles, onReference, onAttach } = props
  const submitLabel = props.submitLabel ?? '创建本机任务'
  const disabled = props.disabled ?? false
  const busy = props.busy ?? false
  const id = useId()
  const canSubmit = !disabled && !busy && !!chatText(document).trim()
  return (
    <div className="composer-stack">
      <SpeechProvider scope={scope} target="new-task" disabled={disabled || busy} maxLength={8000}>
        <ComposerCard
          label="任务要求"
          attachments={attachments}
          aboveEditor={
            <>
              {aboveEditor}
              <SpeechPreview />
            </>
          }
          id={id}
          document={document}
          onDocumentChange={onDocumentChange}
          scope={scope}
          onFiles={onFiles}
          onAttach={onAttach}
          onReference={onReference}
          commands={['plan', 'plan-off']}
          placeholder="输入消息"
          maxLength={8000}
          required
          disabled={disabled || busy}
          leading={toolbar}
          trailing={<TaskComposerTrailing label={submitLabel} busy={busy} disabled={!canSubmit} />}
          onSubmit={(): void => {
            if (canSubmit) onSubmit()
          }}
        />
      </SpeechProvider>
      {children}
    </div>
  )
}
