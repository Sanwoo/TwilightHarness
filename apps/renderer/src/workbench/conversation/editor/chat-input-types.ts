/**
 * Module: renderer/workbench/conversation/editor/chat-input-types
 * Responsibility: public props contract for the chat input component.
 * Boundary: types only.
 */
import type { ChatDocument, ChatReference, ChatScope } from '@workspace/shared/sessions'

export interface ChatInputProps {
  label?: string | undefined
  id?: string | undefined
  document: ChatDocument
  onDocumentChange: (document: ChatDocument) => void
  scope?: ChatScope | undefined
  disabled?: boolean | undefined
  placeholder?: string | undefined
  maxLength?: number | undefined
  required?: boolean | undefined
  onFiles?: ((files: File[]) => void) | undefined
  onReference?: ((reference: ChatReference) => void) | undefined
  onAttach?: (() => void) | undefined
  onStop?: (() => void) | undefined
  onNotice?: ((message: string) => void) | undefined
  commands?: readonly ('plan' | 'plan-off' | 'compact')[] | undefined
}
