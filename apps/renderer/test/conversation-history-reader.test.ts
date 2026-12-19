import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ConversationHistoryRequest, TaskConversationView } from '@workspace/shared/resources'
import { historyReaderKey, historyRequestFor, scrollFollowsTail } from '../src/workbench/conversation/conversation-history-reader.ts'

const input: ConversationHistoryRequest = {
  scopeId: 'scope',
  generation: 'generation',
  projectId: 'project',
  conversationId: 'conversation',
  taskId: 'task',
  taskVersion: 2,
  child: { id: 'child', attempt: 1 },
}

const view = {
  page: { nextCursor: 'older-cursor', newerCursor: 'newer-cursor', indexing: false },
} as unknown as TaskConversationView

test('history reader key changes with authority, access and child scope', () => {
  const key = historyReaderKey(input, 'access-a')
  assert.equal(key, historyReaderKey({ ...input }, 'access-a'))
  assert.notEqual(key, historyReaderKey(input, 'access-b'))
  assert.notEqual(key, historyReaderKey({ ...input, generation: 'next' }, 'access-a'))
  const withoutChild: ConversationHistoryRequest = { ...input }
  delete withoutChild.child
  assert.notEqual(key, historyReaderKey(withoutChild, 'access-a'))
  assert.notEqual(historyReaderKey({ ...input, taskId: 'other' }, 'access-a'), key)
  const samePageInput = { ...input, taskId: 'other' }
  assert.equal(historyReaderKey(samePageInput, 'access-a'), historyReaderKey({ ...input, taskId: 'other' }, 'access-a'))
})

test('history requests choose bounded cursor and anchor parameters per action', () => {
  assert.deepEqual(historyRequestFor(input, { kind: 'latest' }, view), input)
  assert.deepEqual(historyRequestFor({ ...input, cursor: 'stale-cursor' }, { kind: 'latest' }, view), { ...input, cursor: 'stale-cursor' })
  assert.deepEqual(historyRequestFor(input, { kind: 'refresh' }, view), input)
  assert.deepEqual(historyRequestFor(input, { kind: 'older' }, view), { ...input, cursor: 'older-cursor' })
  assert.deepEqual(historyRequestFor(input, { kind: 'newer' }, view), { ...input, cursor: 'newer-cursor' })
  assert.deepEqual(historyRequestFor(input, { kind: 'older' }, undefined), input)
  assert.deepEqual(historyRequestFor(input, { kind: 'anchor', anchor: { projectId: 'p', conversationId: 'c', taskId: 'target', messageId: 'm1', offset: 12, following: false } }, view), {
    ...input,
    anchor: { taskId: 'target', messageId: 'm1' },
  })
  assert.deepEqual(historyRequestFor(input, { kind: 'anchor', anchor: { projectId: 'p', conversationId: 'c', taskId: 'target', messageId: '', offset: 12, following: false } }, view), {
    ...input,
    anchor: { taskId: 'target' },
  })
})

test('scroll follow intent requires the live tail and bottom threshold', () => {
  const viewport = (scrollHeight: number, scrollTop: number, clientHeight: number) => ({ scrollHeight, scrollTop, clientHeight })
  assert.equal(scrollFollowsTail(viewport(1000, 600, 400), false), true)
  assert.equal(scrollFollowsTail(viewport(1000, 575, 400), false), false)
  assert.equal(scrollFollowsTail(viewport(1000, 600, 400), true), false)
})
