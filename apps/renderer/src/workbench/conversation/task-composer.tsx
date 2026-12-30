import { ComposerEditor } from './editor/composer-editor.tsx'
import { chatText } from '@workspace/shared/sessions'
import { SpeechInput } from './speech/speech-input.tsx'
import { useId, type ReactElement, type ReactNode } from 'react'
import { ArrowUp, LoaderCircle, Monitor } from 'lucide-react'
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
  children?: ReactNode | undefined
}
const TaskComposerToolbar = (props: { toolbar: ReactNode; busy: boolean; submitLabel: string; canSubmit: boolean }): ReactElement => (
  <>
    {props.toolbar}
    <div className="composer-submit">
      <span className="composer-context">
        <Monitor aria-hidden="true" />
        本机任务
      </span>
      <TooltipHint content="Enter 发送 · Shift + Enter 换行">
        <Button type="submit" size="icon" aria-label={props.submitLabel} disabled={!props.canSubmit}>
          {props.busy ? <LoaderCircle className="motion-safe:animate-spin" /> : <ArrowUp />}
        </Button>
      </TooltipHint>
    </div>
  </>
)

/** Compose a task with accessible controls; the caller owns execution consent and model readiness. */
export const TaskComposer = ({
  document,
  onDocumentChange,
  onSubmit,
  submitLabel: submitLabelInput,
  disabled: disabledInput,
  busy: busyInput,
  children,
  toolbar,
  attachments,
  scope,
  onFiles,
  onReference,
  onAttach,
}: ComposerProps): ReactElement => {
  const submitLabel = submitLabelInput === undefined ? '创建本机任务' : submitLabelInput
  const disabled = disabledInput === undefined ? false : disabledInput
  const busy = busyInput === undefined ? false : busyInput
  const id = useId()
  const canSubmit = !disabled && !busy && !!chatText(document).trim()
  return (
    <div className="composer-stack">
      <form
        onSubmit={(event): void => {
          event.preventDefault()
          if (canSubmit) onSubmit()
        }}
      >
        <ComposerEditor
          label="任务要求"
          className="task-composer"
          attachments={attachments}
          speech={scope ? <SpeechInput scope={scope} target="new-task" disabled={busy} maxLength={8000} /> : null}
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
          disabled={busy}
          toolbar={<TaskComposerToolbar toolbar={toolbar} busy={busy} submitLabel={submitLabel} canSubmit={canSubmit} />}
        />
        {children}
      </form>
    </div>
  )
}
