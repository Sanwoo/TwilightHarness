import { useEffect, useLayoutEffect, useRef } from 'react'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { $generateJSONFromSelectedNodes } from '@lexical/clipboard'
import { $getSelection, $isRangeSelection, COMMAND_PRIORITY_CRITICAL, COPY_COMMAND, CUT_COMMAND, PASTE_COMMAND } from 'lexical'
import { parseChatDocument, type ChatDocument } from '@workspace/shared/sessions'
import { $partNodes, clipboardParts } from './chat-editor-nodes.ts'
import type { ChatInputProps } from './chat-input.tsx'

const mime = 'application/x-twilight-chat-v1'
const parseClipboardDocument = (data: string): ChatDocument | null => {
  try {
    return parseChatDocument(JSON.parse(data) as unknown)
  } catch {
    return null
  }
}
const $insertClipboardParts = (parts: ChatDocument['parts']): boolean => {
  try {
    const selection = $getSelection()
    if (!$isRangeSelection(selection)) return true
    selection.insertNodes($partNodes(parts))
    return true
  } catch {
    return false
  }
}
/** Preserve structured selections on copy/paste and send file intake through the scoped attachment boundary. */
export const ClipboardPlugin = (props: Pick<ChatInputProps, 'scope' | 'onFiles'> & { onNotice: (message: string) => void }): null => {
  const [editor] = useLexicalComposerContext()
  const current = useRef(props)
  useLayoutEffect((): void => {
    current.current = props
  })
  useEffect((): (() => void) => {
    /** Copy a selected fragment in both readable text and validated structured form. */
    const copy = (event: ClipboardEvent | KeyboardEvent | null, cut = false): boolean => {
      if (!event || !('clipboardData' in event) || !event.clipboardData) return false
      const selection = $getSelection()
      if (!$isRangeSelection(selection) || selection.isCollapsed()) return false
      const parts = clipboardParts($generateJSONFromSelectedNodes(editor, selection).nodes)
      const tail = parts.at(-1)
      if (tail?.kind === 'text') tail.text = tail.text.replace(/\n$/, '')
      event.preventDefault()
      event.clipboardData.setData('text/plain', selection.getTextContent())
      event.clipboardData.setData(mime, JSON.stringify({ version: 1, parts, attachments: [] }))
      if (cut) selection.removeText()
      return true
    }
    const copyOff = editor.registerCommand(COPY_COMMAND, (event): boolean => copy(event), COMMAND_PRIORITY_CRITICAL)
    const cutOff = editor.registerCommand(CUT_COMMAND, (event): boolean => copy(event, true), COMMAND_PRIORITY_CRITICAL)
    const pasteOff = editor.registerCommand(
      PASTE_COMMAND,
      (event): boolean => {
        if (!('clipboardData' in event) || !event.clipboardData) return false
        if (event.clipboardData.files.length) {
          event.preventDefault()
          current.current.onFiles?.(Array.from(event.clipboardData.files))
          return true
        }
        const data = event.clipboardData.getData(mime)
        if (!data) return false
        event.preventDefault()
        const document = parseClipboardDocument(data)
        if (!document || (!current.current.scope && document.parts.some((part): boolean => part.kind !== 'text')) || !$insertClipboardParts(document.parts)) {
          current.current.onNotice('粘贴引用格式无效，请使用纯文本或重新选择引用。')
        }
        return true
      },
      COMMAND_PRIORITY_CRITICAL,
    )
    return (): void => {
      copyOff()
      cutOff()
      pasteOff()
    }
  }, [editor])
  return null
}
