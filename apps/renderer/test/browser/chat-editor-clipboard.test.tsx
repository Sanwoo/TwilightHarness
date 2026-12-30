import { act, useEffect, useState, type ReactElement } from 'react'
import { expect, test } from 'vitest'
import { $getRoot, $getSelection, $isRangeSelection, type LexicalEditor, type RangeSelection } from 'lexical'
import { LexicalComposer } from '@lexical/react/LexicalComposer'
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { ContentEditable } from '@lexical/react/LexicalContentEditable'
import { PlainTextPlugin } from '@lexical/react/LexicalPlainTextPlugin'
import { chatDocument } from '@workspace/shared/sessions'
import { $readParts, $writeDocument, ReferenceNode } from '../../src/workbench/conversation/editor/chat-editor-nodes.ts'
import { ClipboardPlugin } from '../../src/workbench/conversation/editor/chat-editor-clipboard.tsx'
import { mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const mime = 'application/x-twilight-chat-v1'
const scope = { scopeId: 'clipboard', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }
const notice = '粘贴引用格式无效，请使用纯文本或重新选择引用。'
const structured = JSON.stringify({
  version: 1,
  parts: [
    { kind: 'text', text: '看 ' },
    { kind: 'session', id: 'session-a', label: '会话', taskId: 'task', version: 1, attempt: 1 },
    { kind: 'text', text: ' 内容' },
  ],
  attachments: [],
})

const Probe = ({ onReady }: { onReady: (editor: LexicalEditor) => void }): null => {
  const [editor] = useLexicalComposerContext()
  useEffect((): void => {
    onReady(editor)
  }, [editor, onReady])
  return null
}

const Editor = ({ onReady, onNotice }: { onReady: (editor: LexicalEditor) => void; onNotice: (message: string) => void }): ReactElement => {
  const [config] = useState(() => ({
    namespace: 'clipboard-test',
    nodes: [ReferenceNode],
    editable: true,
    onError: (error: Error): never => {
      throw error
    },
    editorState: (): void => $writeDocument(chatDocument()),
  }))
  return (
    <LexicalComposer initialConfig={config}>
      <PlainTextPlugin contentEditable={<ContentEditable aria-label="粘贴测试" className="chat-editor" />} placeholder={null} ErrorBoundary={LexicalErrorBoundary} />
      <ClipboardPlugin scope={scope} onNotice={onNotice} />
      <Probe onReady={onReady} />
    </LexicalComposer>
  )
}

const paste = async (fixture: ReturnType<typeof mountBrowserTest>, data: string): Promise<void> => {
  const clipboard = new DataTransfer()
  clipboard.setData(mime, data)
  await settleBrowserTest(() => {
    fixture.container.querySelector<HTMLElement>('[role="textbox"]')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }))
  })
}

test('structured clipboard paste inserts references and reports parse or insertion failures', async (): Promise<void> => {
  const fixture = mountBrowserTest()
  const notices: string[] = []
  let editor: LexicalEditor | undefined
  try {
    await settleBrowserTest(() => {
      fixture.root.render(
        <Editor
          onReady={(value): void => {
            editor = value
          }}
          onNotice={(message): void => {
            notices.push(message)
          }}
        />,
      )
    })
    await act(async () => {
      editor!.focus()
      editor!.update((): void => {
        $getRoot().selectEnd()
      })
    })
    await paste(fixture, structured)
    let text = ''
    let parts: ReturnType<typeof $readParts> = []
    editor!.getEditorState().read((): void => {
      text = $getRoot().getTextContent()
      parts = $readParts()
    })
    expect(notices).toEqual([])
    expect(text).toBe('看 @会话 内容')
    expect(parts).toEqual([
      { kind: 'text', text: '看 ' },
      { kind: 'session', id: 'session-a', label: '会话', taskId: 'task', version: 1, attempt: 1 },
      { kind: 'text', text: ' 内容' },
    ])
    await paste(fixture, '{"version":1')
    expect(notices).toEqual([notice])
    let selection: RangeSelection | undefined
    editor!.getEditorState().read((): void => {
      const current = $getSelection()
      if ($isRangeSelection(current)) selection = current
    })
    const prototype = Object.getPrototypeOf(selection) as RangeSelection
    const insertNodes = prototype.insertNodes
    prototype.insertNodes = (): void => {
      throw new Error('insert failed')
    }
    try {
      await paste(fixture, structured)
    } finally {
      prototype.insertNodes = insertNodes
    }
    expect(notices).toEqual([notice, notice])
  } finally {
    await fixture.dispose()
  }
})
