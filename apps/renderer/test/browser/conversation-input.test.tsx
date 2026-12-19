import { act, useState, type ReactElement } from 'react'
import { expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { chatDocument, chatText, type ConversationView } from '@workspace/shared/sessions'
import { ChatInput } from '../../src/workbench/conversation/editor/chat-input.tsx'
import { ConversationQueue } from '../../src/workbench/conversation/conversation-queue.tsx'
import { SentChatInput } from '../../src/workbench/conversation/sent-chat-input.tsx'
import { ReadingVisibility } from '../../src/hooks/reading-visibility.ts'
import { useLocalView } from '../../src/app/local-state.ts'
import { clickButton, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'audit-fixes', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }

const fill = async (name: string, value: string): Promise<void> => {
  await act(async () => {
    await page.getByLabelText(name, { exact: true }).fill(value)
  })
}

const typeText = async (name: string, value: string): Promise<void> => {
  await act(async () => {
    const input = page.getByLabelText(name, { exact: true })
    await userEvent.clear(input)
    await userEvent.type(input, value)
  })
}

test('complete commands submit and empty candidates preserve normal keyboard behavior', async () => {
  const sent: string[] = []
  const Editor = (): ReactElement => {
    const [document, change] = useState(chatDocument())
    return (
      <form
        onSubmit={(event): void => {
          event.preventDefault()
          sent.push(chatText(document))
        }}
      >
        <ChatInput label="后续要求" id="followup" document={document} onDocumentChange={change} commands={['plan', 'plan-off', 'compact']} />
        <button type="submit">发送测试输入</button>
      </form>
    )
  }
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() => fixture.root.render(<Editor />))
    await act(async () => {
      await page.getByRole('textbox', { name: '后续要求' }).fill('/compact')
      await userEvent.keyboard('{Enter}')
    })
    expect(sent).toEqual(['/compact'])
    await act(async () => {
      await page.getByRole('textbox', { name: '后续要求' }).fill('/unknown')
      await userEvent.keyboard('{Tab}')
    })
    expect(document.activeElement?.textContent).toBe('发送测试输入')
    await act(async () => {
      await page.getByRole('textbox', { name: '后续要求' }).fill('/unknown')
      await userEvent.keyboard('{Shift>}{Enter}{/Shift}')
    })
    expect(sent).toHaveLength(1)
    await fill('后续要求', '/pl')
    await act(async () => {
      await userEvent.keyboard('{Shift>}{Enter}{/Shift}')
    })
    expect(fixture.container.querySelector('[role="textbox"]')!.textContent).toBe('/pl')
    expect(fixture.container.querySelector('[role="textbox"] br')).not.toBeNull()
    expect(sent).toHaveLength(1)
    await typeText('后续要求', '/comp')
    await act(async () => {
      await userEvent.keyboard('{Enter}')
    })
    expect(sent).toHaveLength(1)
    expect(fixture.container.querySelector('[role="textbox"]')!.textContent).toBe('/compact ')
    await act(async () => {
      await userEvent.keyboard('{Enter}')
    })
    expect(sent.map((text) => text.trim())).toEqual(['/compact', '/compact'])
    await fill('后续要求', '/unknown')
    await act(async () => {
      await userEvent.keyboard('{Enter}')
    })
    expect(sent.at(-1)?.trim()).toBe('/unknown')
    await settleBrowserTest(() => fixture.container.querySelector('[role="textbox"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true })))
    expect(sent).toHaveLength(3)
  } finally {
    await fixture.dispose()
  }
})

test('queue edits remain recoverable after their turn completes and require explicit discard', async () => {
  const conversation: ConversationView = {
    id: scope.conversationId,
    rootTaskId: 'task',
    firstTurnId: 'turn',
    latestTaskId: 'task',
    revision: 1,
    held: false,
    turns: [
      {
        id: 'turn',
        requestId: 'request',
        source: { kind: 'user' },
        content: [{ kind: 'text', text: 'original' }],
        target: 'next-turn',
        wakeup: true,
        inputHash: 'a'.repeat(64),
        acceptedAt: 1,
        acceptedRevision: 1,
        queueOrder: 1,
        included: [],
        submittedTaskId: 'task',
        submittedTaskVersion: 1,
        previousTaskId: null,
        revision: 1,
        text: 'original',
        status: 'waiting',
        notice: '',
        createdAt: 1,
        projectVersion: 1,
      },
    ],
  }
  const restored: string[] = []
  const fixture = mountBrowserTest()
  const render = (turns = conversation.turns): void =>
    fixture.root.render(
      <ConversationQueue
        scope={scope}
        conversation={{ ...conversation, turns }}
        receipts={[]}
        disabled={false}
        projectVersion={1}
        running
        canResume
        send={async () => false}
        restore={(text) => restored.push(text)}
      />,
    )
  try {
    await settleBrowserTest(render)
    await clickButton('编辑要求')
    await fill('编辑排队要求', 'not saved yet')
    await settleBrowserTest(() => render([]))
    expect(fixture.container.querySelector('textarea')!.value).toBe('not saved yet')
    await expect.element(page.getByRole('button', { name: '保存排队要求' })).toBeDisabled()
    await settleBrowserTest(() => fixture.root.render(null))
    await settleBrowserTest(() => render([]))
    await clickButton('恢复到输入框')
    expect(restored).toEqual(['not saved yet'])
    await clickButton('放弃修改')
    expect(fixture.container.querySelector('[aria-label="发送队列"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('returning to a long conversation reuses sent-input metadata until authority changes', async () => {
  let reads = 0
  const fixture = mountBrowserTest({
    readChatInput: async () => {
      reads++
      return { version: 1, parts: [{ kind: 'text', text: 'private metadata' }], attachments: [] }
    },
  })
  const render = (visible: boolean, taskVersion = 1): void =>
    fixture.root.render(
      <ReadingVisibility value={visible}>
        {Array.from({ length: 40 }, (_, index) => (
          <SentChatInput key={index} scope={scope} taskId={`task-${index}`} taskVersion={taskVersion} text="public history" />
        ))}
      </ReadingVisibility>,
    )
  try {
    await settleBrowserTest(() => render(true))
    expect(reads).toBe(40)
    await settleBrowserTest(() => render(false))
    await settleBrowserTest(() => render(true))
    expect(reads).toBe(40)
    await settleBrowserTest(() => fixture.root.render(null))
    await settleBrowserTest(() => render(true))
    expect(reads).toBe(40)
    await settleBrowserTest(() => render(true, 2))
    expect(reads).toBe(80)
    await settleBrowserTest(() => render(false, 2))
    await settleBrowserTest(() => render(true, 2))
    expect(reads).toBe(80)
    await settleBrowserTest(() => render(false, 2))
    await settleBrowserTest(() => useLocalView.setState({ projectAccess: { project: 'changed' } }))
    expect(fixture.container.textContent).not.toContain('private metadata')
    await settleBrowserTest(() => render(true, 2))
    expect(reads).toBe(120)
  } finally {
    await fixture.dispose()
  }
})
