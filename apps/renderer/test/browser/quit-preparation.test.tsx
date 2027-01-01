import { act, type ReactElement } from 'react'
import { expect, test } from 'vitest'
import { type ChatAttachment, type ChatDraft, chatDocument, chatText } from '@workspace/shared/sessions'
import type { QuitPreparation, QuitPreparationResult } from '@workspace/shared/shell'
import { useQuitPreparation } from '../../src/app/quit-preparation.ts'
import { useLocalView } from '../../src/app/local-state.ts'
import { useSpeechView } from '../../src/workbench/conversation/speech/speech-state.ts'
import { changeStructuredDraft, clearStructuredDrafts, currentStructuredDraft, flushAllStructuredDrafts, loadStructuredDraft } from '../../src/workbench/conversation/editor/structured-drafts.ts'
import { hasPendingNativeSelection, pendingChatAttachment, useChatAttachments } from '../../src/workbench/conversation/editor/chat-attachment-state.ts'
import { mountBrowserTest, settleBrowserTest, localSnapshot } from './fixture.tsx'

const scope = { scopeId: 'quit-test', generation: 'one', projectId: 'project', conversationId: 'session' }
const local = localSnapshot(scope)
const View = (): ReactElement => {
  const preparing = useQuitPreparation()
  const attachments = useChatAttachments(scope, preparing)
  return (
    <button disabled={preparing} onClick={() => attachments.intake()}>
      添加附件
    </button>
  )
}

test('quit drains edits arriving during a save, then cancellation restores editing', async () => {
  let request: (request: QuitPreparation) => void = () => {}
  const replies: QuitPreparationResult[] = []
  const saved: string[] = []
  const first = Promise.withResolvers<ChatDraft>()
  const fixture = mountBrowserTest({
    onQuitPreparation: (listener) => {
      request = listener
      return () => {}
    },
    completeQuitPreparation: async (result) => {
      replies.push(result)
    },
    loadChatDraft: async () => ({ document: chatDocument(), revision: 0, issues: [] }),
    saveChatDraft: async ({ document, expectedRevision }) => {
      saved.push(chatText(document))
      return saved.length === 1 ? first.promise : { document, revision: expectedRevision + 1, issues: [] }
    },
  })
  try {
    await act(async () => {
      await loadStructuredDraft(scope)
    })
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(<View />)
      changeStructuredDraft(scope, chatDocument('first'))
    })
    await settleBrowserTest(() => request({ requestId: 'first-quit', phase: 'prepare' }))
    await expect.poll(() => saved.length).toBe(1)
    expect(fixture.container.querySelector('button')!.disabled).toBe(true)
    expect(replies).toHaveLength(0)
    await settleBrowserTest(() => changeStructuredDraft(scope, chatDocument('latest')))
    await settleBrowserTest(() => first.resolve({ document: chatDocument('first'), revision: 1, issues: [] }))
    await expect.poll(() => replies[0]?.status).toBe('ready')
    expect(saved).toEqual(['first', 'latest'])
    await settleBrowserTest(() => request({ requestId: 'first-quit', phase: 'cancel' }))
    expect(fixture.container.querySelector('button')!.disabled).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('quit saves changed loaded sessions without rewriting pristine or unrelated profile drafts', async () => {
  const saved: string[] = []
  const other = { ...scope, conversationId: 'other' }
  const pristine = { ...scope, conversationId: 'pristine' }
  const retired = { ...scope, scopeId: 'retired' }
  const fixture = mountBrowserTest({
    loadChatDraft: async ({ conversationId }) => ({ document: conversationId === 'pristine' ? chatDocument() : { ...chatDocument('saved'), submissionId: 'saved-id' }, revision: 1, issues: [] }),
    saveChatDraft: async ({ conversationId, document, expectedRevision }) => {
      saved.push(conversationId)
      return { document, revision: expectedRevision + 1, issues: [] }
    },
  })
  try {
    await Promise.all([scope, other, pristine, retired].map((scope) => loadStructuredDraft(scope)))
    changeStructuredDraft(scope, chatDocument('first session'))
    changeStructuredDraft(other, chatDocument('second session'))
    changeStructuredDraft(retired, chatDocument('retired session'))
    await flushAllStructuredDrafts(scope)
    expect(saved.sort()).toEqual(['other', 'session'])
  } finally {
    await fixture.dispose()
  }
})

test.each(['recording', 'transcribing'] as const)('quit is blocked during %s and leaves the app editable', async (phase) => {
  let request: (request: QuitPreparation) => void = () => {}
  const replies: QuitPreparationResult[] = []
  const fixture = mountBrowserTest({
    onQuitPreparation: (listener) => {
      request = listener
      return () => {}
    },
    completeQuitPreparation: async (result) => {
      replies.push(result)
    },
  })
  try {
    await settleBrowserTest(() => {
      useSpeechView.setState({ phase })
      fixture.root.render(<View />)
    })
    await settleBrowserTest(() => request({ requestId: 'speech', phase: 'prepare' }))
    await expect.poll(() => replies[0]?.status).toBe('blocked')
    expect(fixture.container.querySelector('button')!.disabled).toBe(false)
  } finally {
    useSpeechView.setState({ phase: 'idle' })
    await fixture.dispose()
  }
})

test('pending attachment intake blocks quit until its final draft is saved', async () => {
  let request: (request: QuitPreparation) => void = () => {}
  const replies: QuitPreparationResult[] = []
  const intake = Promise.withResolvers<ChatAttachment[]>()
  const fixture = mountBrowserTest({
    onQuitPreparation: (listener) => {
      request = listener
      return () => {}
    },
    completeQuitPreparation: async (result) => {
      replies.push(result)
    },
    loadChatDraft: async () => ({ document: chatDocument(), revision: 0, issues: [] }),
    saveChatDraft: async ({ document, expectedRevision }) => ({ document, revision: expectedRevision + 1, issues: [] }),
    chooseChatFiles: () => intake.promise,
  })
  try {
    await act(async () => {
      await loadStructuredDraft(scope)
    })
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(<View />)
    })
    await settleBrowserTest(() => fixture.container.querySelector('button')!.click())
    await settleBrowserTest(() => request({ requestId: 'importing', phase: 'prepare' }))
    await expect.poll(() => replies[0]?.status).toBe('blocked')
    await settleBrowserTest(() => intake.resolve([]))
    await settleBrowserTest(() => request({ requestId: 'imported', phase: 'prepare' }))
    await expect.poll(() => replies[1]?.status).toBe('ready')
  } finally {
    intake.resolve([])
    await fixture.dispose()
  }
})

test('failed draft save retains content and can be retried after cancelling quit', async () => {
  let request: (request: QuitPreparation) => void = () => {}
  const replies: QuitPreparationResult[] = []
  let fail = true
  const fixture = mountBrowserTest({
    onQuitPreparation: (listener) => {
      request = listener
      return () => {}
    },
    completeQuitPreparation: async (result) => {
      replies.push(result)
    },
    loadChatDraft: async () => ({ document: chatDocument(), revision: 0, issues: [] }),
    saveChatDraft: async ({ document, expectedRevision }) => {
      if (fail) throw new Error('disk unavailable')
      return { document, revision: expectedRevision + 1, issues: [] }
    },
  })
  try {
    await act(async () => {
      await loadStructuredDraft(scope)
    })
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(<View />)
      changeStructuredDraft(scope, chatDocument('keep me'))
    })
    await settleBrowserTest(() => request({ requestId: 'failed', phase: 'prepare' }))
    await expect.poll(() => replies[0]?.status).toBe('failed')
    expect(chatText(currentStructuredDraft(scope)!)).toBe('keep me')
    await settleBrowserTest(() => request({ requestId: 'failed', phase: 'cancel' }))
    fail = false
    await settleBrowserTest(() => request({ requestId: 'retry', phase: 'prepare' }))
    await expect.poll(() => replies[1]?.status).toBe('ready')
  } finally {
    await fixture.dispose()
  }
})

test('clearing drafts drops pending native selections without waiting for late results', async () => {
  const selected = Promise.withResolvers<ChatAttachment[]>()
  const fixture = mountBrowserTest({
    loadChatDraft: async () => ({ document: chatDocument(), issues: [], revision: 0 }),
    saveChatDraft: async ({ document, expectedRevision }) => ({ document, issues: [], revision: expectedRevision + 1 }),
    chooseChatFiles: () => selected.promise,
  })
  try {
    await loadStructuredDraft(scope)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(<View />)
    })
    await settleBrowserTest(() => fixture.container.querySelector('button')!.click())
    expect(hasPendingNativeSelection(scope)).toBe(true)
    expect(pendingChatAttachment(scope)).toBe(scope)
    await settleBrowserTest(() => clearStructuredDrafts())
    expect(hasPendingNativeSelection(scope)).toBe(false)
    expect(pendingChatAttachment(scope)).toBeUndefined()
    await settleBrowserTest(() => selected.resolve([{ id: 'late', name: 'late', state: 'failed', error: 'example' }]))
    expect(currentStructuredDraft(scope)).toBeUndefined()
  } finally {
    selected.resolve([])
    await fixture.dispose()
  }
})

test('attachment imports keep their selection order when the second batch finishes first', async () => {
  const first = Promise.withResolvers<ChatAttachment[]>()
  const second = Promise.withResolvers<ChatAttachment[]>()
  let count = 0
  const fixture = mountBrowserTest({
    loadChatDraft: async () => ({ document: chatDocument(), issues: [], revision: 0 }),
    chooseChatFiles: () => (++count === 1 ? first.promise : second.promise),
    saveChatDraft: async ({ document, expectedRevision }) => ({ document, issues: [], revision: expectedRevision + 1 }),
  })
  try {
    await loadStructuredDraft(scope)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      fixture.root.render(<View />)
    })
    const add = fixture.container.querySelector('button')!
    await settleBrowserTest(() => {
      add.click()
      add.click()
    })
    await settleBrowserTest(() => second.resolve([{ id: 'b', name: 'second', state: 'failed', error: 'example' }]))
    await settleBrowserTest(() => first.resolve([{ id: 'a', name: 'first', state: 'failed', error: 'example' }]))
    expect(currentStructuredDraft(scope)?.attachments.map((file) => file.name)).toEqual(['first', 'second'])
  } finally {
    await fixture.dispose()
  }
})
