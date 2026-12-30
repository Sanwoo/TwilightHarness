import { useEffect, useLayoutEffect, useRef } from 'react'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { chatText, parseChatDocument, type ChatDocument } from '@workspace/shared/sessions'
import { $writeDocument, $readParts } from './chat-editor-nodes.ts'
import type { ChatInputProps } from './chat-input.tsx'

const isValidChatDocument = (document: ChatDocument, maxLength: number | undefined): boolean => {
  try {
    parseChatDocument(document)
    return chatText(document).length <= (maxLength ?? 8000)
  } catch {
    return false
  }
}

/** Synchronize one controlled document, validate edits, and leave selection-only changes out of business saves. */
export const DocumentPlugin = (props: Pick<ChatInputProps, 'document' | 'onDocumentChange' | 'disabled' | 'maxLength'> & { onNotice: (message: string) => void }): null => {
  const [editor] = useLexicalComposerContext()
  const current = useRef(props)
  const partsKey = JSON.stringify(props.document.parts)
  const last = useRef(partsKey)
  useLayoutEffect((): void => {
    current.current = props
  })
  useEffect((): void => {
    editor.setEditable(!props.disabled)
  }, [editor, props.disabled])
  useEffect((): void => {
    if (last.current === partsKey) return
    last.current = partsKey
    editor.update((): void => $writeDocument(current.current.document), { tag: 'external-draft' })
  }, [editor, partsKey])
  useEffect(
    (): (() => void) =>
      editor.registerUpdateListener(({ editorState, prevEditorState, tags, dirtyElements, dirtyLeaves }): void => {
        if (tags.has('external-draft') || (!dirtyElements.size && !dirtyLeaves.size)) return
        editorState.read((): void => {
          const document = { ...current.current.document, parts: $readParts() }
          if (!isValidChatDocument(document, current.current.maxLength)) {
            current.current.onNotice(`输入过长或引用过多（最多 ${current.current.maxLength ?? 8000} 字）。`)
            queueMicrotask((): void => editor.setEditorState(prevEditorState))
            return
          }
          const serialized = JSON.stringify(document.parts)
          if (serialized !== last.current) {
            last.current = serialized
            current.current.onDocumentChange(document)
          }
        })
      }),
    [editor],
  )
  return null
}
