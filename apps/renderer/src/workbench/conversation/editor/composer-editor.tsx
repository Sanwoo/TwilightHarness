import { useState, type FormEvent, type MouseEvent, type ReactElement, type ReactNode } from 'react'
import { useQuitState } from '../../../app/quit-state.ts'
import { ChatInput, type ChatInputProps } from './chat-input.tsx'

interface ComposerCardProps extends ChatInputProps {
  label: string
  attachments?: ReactNode | undefined
  aboveEditor?: ReactNode | undefined
  leading?: ReactNode | undefined
  trailing?: ReactNode | undefined
  onSubmit: () => void
}

const interactiveSelector =
  'button, a, input, textarea, select, [role="combobox"], [data-slot="select-trigger"], [contenteditable="true"], .composer-attachment-slot, .composer-above-editor, .model-picker'

/** Compose the four-section card shell while callers own submission, speech and task controls. */
export const ComposerCard = ({ label, attachments, aboveEditor, leading, trailing, onSubmit, ...input }: ComposerCardProps): ReactElement => {
  const preparing = useQuitState((state) => state.preparing)
  const [notice, setNotice] = useState('')
  const disabled = input.disabled || preparing
  const handleClick = (event: MouseEvent<HTMLFormElement>): void => {
    if (disabled || !(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return
    if (event.target instanceof Element && event.target.closest(interactiveSelector)) return
    const editor = event.currentTarget.querySelector<HTMLElement>('.composer-editor')
    if (editor?.getAttribute('contenteditable') === 'true') editor.focus()
  }
  return (
    <form
      className="composer-card"
      aria-label={label}
      data-disabled={disabled ? 'true' : undefined}
      onSubmit={(event: FormEvent<HTMLFormElement>): void => {
        event.preventDefault()
        onSubmit()
      }}
      onClick={handleClick}
    >
      <div className="composer-attachment-slot">{attachments}</div>
      <div className="composer-above-editor">
        {aboveEditor}
        {notice ? (
          <p role="status" className="composer-editor-notice">
            {notice}
          </p>
        ) : null}
      </div>
      <ChatInput {...input} label={label} disabled={disabled} onNotice={setNotice} />
      <div className="composer-toolbar">
        <div className="composer-toolbar-leading">{leading}</div>
        <div className="composer-toolbar-trailing">{trailing}</div>
      </div>
    </form>
  )
}
