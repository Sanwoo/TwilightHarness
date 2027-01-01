import { LexicalComposer } from '@lexical/react/LexicalComposer'
import { PlainTextPlugin } from '@lexical/react/LexicalPlainTextPlugin'
import { ContentEditable } from '@lexical/react/LexicalContentEditable'
import { HistoryPlugin } from '@lexical/react/LexicalHistoryPlugin'
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary'
import { useState, type DragEvent, type ReactElement } from 'react'
import type { ChatReference } from '@workspace/shared/sessions'
import { ReferenceNode, $writeDocument } from './chat-editor-nodes.ts'
import { useQuitState } from '../../../app/quit-state.ts'
import { EditorBehavior } from './chat-input-behavior'
import type { ChatInputProps } from './chat-input-types'

export type { ChatInputProps } from './chat-input-types'

const handleDragOver = (props: ChatInputProps, event: DragEvent<HTMLDivElement>): void => {
  if (props.onFiles && event.dataTransfer.types.includes('Files')) event.preventDefault()
}

const handleDrop = (props: ChatInputProps, event: DragEvent<HTMLDivElement>): void => {
  if (props.onFiles && event.dataTransfer.files.length) {
    event.preventDefault()
    if (!props.disabled) props.onFiles(Array.from(event.dataTransfer.files))
  }
}

/** Provide a bounded plain-text editor with atomic references, native selection and undo history. */
export const ChatInput = (input: ChatInputProps): ReactElement => {
  const preparing = useQuitState((state) => state.preparing)
  const props = { ...input, disabled: input.disabled || preparing }
  const [config] = useState(() => ({
    namespace: 'twilight-chat-v1',
    nodes: [ReferenceNode],
    editable: !props.disabled,
    onError: (error: Error): never => {
      throw error
    },
    editorState: (): void => $writeDocument(props.document),
  }))
  return (
    <div className="composer-editor-viewport" onDragOver={(event): void => handleDragOver(props, event)} onDrop={(event): void => handleDrop(props, event)}>
      <label className="sr-only" htmlFor={props.id}>
        {props.label ?? '任务要求'}
      </label>
      <LexicalComposer initialConfig={config}>
        <PlainTextPlugin
          contentEditable={
            <ContentEditable
              id={props.id}
              className="composer-editor"
              aria-label={props.label ?? '任务要求'}
              aria-multiline="true"
              onKeyDownCapture={(event): void => {
                const id = (event.target as HTMLElement).dataset.chatReference
                if (id && (event.key === 'Enter' || event.key === ' ')) {
                  event.preventDefault()
                  event.stopPropagation()
                  const reference = props.document.parts.find((part): part is ChatReference => part.kind !== 'text' && part.id === id)
                  if (reference) props.onReference?.(reference)
                }
              }}
              aria-disabled={props.disabled}
              aria-required={props.required}
              onClick={(event): void => {
                const id = (event.target as HTMLElement).closest<HTMLElement>('[data-chat-reference]')?.dataset.chatReference
                const ref = props.document.parts.find((part): part is ChatReference => part.kind !== 'text' && part.id === id)
                if (ref) props.onReference?.(ref)
              }}
            />
          }
          placeholder={<div className="chat-placeholder">{props.placeholder ?? '输入要求，@ 引用资料，/ 查看命令…'}</div>}
          ErrorBoundary={LexicalErrorBoundary}
        />
        <HistoryPlugin />
        <EditorBehavior {...props} />
      </LexicalComposer>
    </div>
  )
}
