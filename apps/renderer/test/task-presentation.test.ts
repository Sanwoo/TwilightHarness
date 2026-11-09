import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ConversationTurnDisplay } from '@workspace/contracts'
import { conversationTurns, type ConversationEntry } from '../src/execution/task-presentation.ts'

test('turn indexes preserve first identity match, message order and fallback placement', (): void => {
  const first: ConversationTurnDisplay = { id: 'turn', taskId: 'task', taskVersion: 1, attempt: 0, revision: 1, order: 0, phase: 'completed', elapsedMs: null, toolCount: 0, completedTools: 0 }
  const second = { ...first, id: 'second', order: 1 }
  const duplicate = { ...first, taskId: 'another-task', order: 2 }
  const fallback = { ...first, id: 'fallback', taskId: 'latest-task' }
  const entries: ConversationEntry[] = [
    { id: 'a', role: 'assistant', text: 'first task match', taskId: 'task', at: 0 },
    { id: 'b', role: 'assistant', text: 'explicit turn', taskId: 'task', turnId: 'second', at: 1 },
    { id: 'c', role: 'assistant', text: 'first turn match', taskId: 'another-task', turnId: 'turn', at: 2 },
    { id: 'd', role: 'assistant', text: 'unmatched turn stays unmatched', taskId: 'task', turnId: 'missing', at: 3 },
    { id: 'e', role: 'assistant', text: 'fallback', taskId: 'latest-task', at: 4 },
  ]
  const result = conversationTurns({ messages: entries, turns: [first, second, duplicate], truncated: false, unavailable: false }, entries, fallback)
  assert.deepEqual(
    result.map((group) => group.messages.map((message) => message.id)),
    [['a', 'c'], ['b'], [], ['e']],
  )
  assert.equal(result[3]!.turn.order, 3)
  assert.deepEqual(conversationTurns(undefined, [entries[4]!], fallback)[0]!.messages, [entries[4]])
})
