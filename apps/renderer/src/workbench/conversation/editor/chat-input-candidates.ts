/**
 * Module: renderer/workbench/conversation/editor/chat-input-candidates
 * Responsibility: typeahead trigger detection and candidate identities for chat input.
 * Boundary: pure Lexical helpers; no IPC.
 */
import { MenuOption } from '@lexical/react/LexicalTypeaheadMenuPlugin'
import { $getSelection, $isRangeSelection, $isTextNode } from 'lexical'
import type { ChatReference } from '@workspace/shared/sessions'
import { ReferenceNode } from './chat-editor-nodes'

// Trigger detection and candidate identities for the chat input typeahead menu.
export interface Trigger {
  kind: '@' | '/'
  query: string
  key: string
  start: number
  end: number
}
export interface Choice {
  id: string
  label: string
  detail: string
  reference?: ChatReference
  action?: 'attach' | 'clear' | 'stop'
  text?: string
}
export class Candidate extends MenuOption {
  readonly choice: Choice
  constructor(choice: Choice) {
    super(choice.id)
    this.choice = choice
  }
}
export const noChoices: Choice[] = []
/** Detect a word-boundary trigger in an ordinary text node, never inside a reference or URL. */
export const $trigger = (): Trigger | null => {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return null
  const node = selection.anchor.getNode()
  if (!$isTextNode(node) || node instanceof ReferenceNode) return null
  const text = node.getTextContent().slice(0, selection.anchor.offset)
  const match = /(?:^|\s)([@/])([^\s@/]{0,160})$/.exec(text)
  if (!match) return null
  return { kind: match[1] as '@' | '/', query: match[2]!, key: node.getKey(), start: text.length - match[2]!.length - 1, end: text.length }
}
/** Bind editor history, IME-safe keyboard routing, clipboard and a collision-aware candidate popup. */
