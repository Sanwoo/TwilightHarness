import type { ReactElement, ReactNode } from 'react'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { InputGroup, InputGroupAddon } from '@workspace/ui/components/input-group'
import { ChatInput, type ChatInputProps } from './chat-input.tsx'

interface ComposerEditorProps extends ChatInputProps {
  label: string
  className?: string | undefined
  attachments?: ReactNode | undefined
  speech?: ReactNode | undefined
  toolbar: ReactNode
}
/** Share the editor layout while callers own consent, submission and task controls. */
export const ComposerEditor = ({ label, className, attachments, speech, toolbar, ...input }: ComposerEditorProps): ReactElement => (
  <Field>
    <FieldLabel className="sr-only" htmlFor={input.id}>
      {label}
    </FieldLabel>
    <InputGroup className={className}>
      <ChatInput {...input} label={label} />
      {attachments}
      {speech}
      <InputGroupAddon align="block-end" className="justify-between">
        {toolbar}
      </InputGroupAddon>
    </InputGroup>
  </Field>
)
