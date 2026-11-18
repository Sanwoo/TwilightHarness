import { ComposerEditor } from './editor/composer-editor.tsx'
import { chatText } from '@workspace/shared/sessions'
import { SpeechInput } from './speech/speech-input.tsx'
import { useId, type ReactElement, type ReactNode } from 'react'
import { ArrowUp, LoaderCircle, Monitor } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'

import { type ChatInputProps } from './editor/chat-input.tsx'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'

interface ComposerProps extends Pick<ChatInputProps, 'document' | 'onDocumentChange' | 'scope' | 'onFiles' | 'onReference' | 'onAttach'> {
  submitLabel?: string
  onSubmit: () => void
  disabled?: boolean
  busy?: boolean
  mode?: 'fake' | 'real'
  onModeChange?: (value: 'fake' | 'real') => void
  toolbar?: ReactNode
  attachments?: ReactNode
  children?: ReactNode
}
/** Compose a task with accessible controls; the caller owns execution consent. */
export const TaskComposer = ({
  document,
  onDocumentChange,
  onSubmit,
  submitLabel = '创建本机任务',
  disabled = false,
  busy = false,
  mode = 'fake',
  onModeChange,
  children,
  toolbar,
  attachments,
  scope,
  onFiles,
  onReference,
  onAttach,
}: ComposerProps): ReactElement => {
  const id = useId()
  const value = chatText(document)
  return (
    <div className="composer-stack">
      <form
        onSubmit={(event): void => {
          event.preventDefault()
          if (!disabled && !busy && value.trim()) onSubmit()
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
          toolbar={
            <>
              {toolbar}
              <div className="composer-submit">
                {onModeChange ? (
                  <Select value={mode} onValueChange={(value: string): void => onModeChange(value === 'real' ? 'real' : 'fake')} disabled={busy}>
                    <SelectTrigger aria-label="执行模式" size="sm">
                      <Monitor />
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="fake">模拟模式</SelectItem>
                        <SelectItem value="real">真实模型</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                ) : (
                  <span className="composer-context">
                    <Monitor aria-hidden="true" />
                    本机任务
                  </span>
                )}
                <Button type="submit" size="icon" aria-label={submitLabel} title="Enter 发送 · Shift + Enter 换行" disabled={disabled || busy || !value.trim()}>
                  {busy ? <LoaderCircle className="motion-safe:animate-spin" /> : <ArrowUp />}
                </Button>
              </div>
            </>
          }
        />
        {children}
      </form>
    </div>
  )
}
