import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeHistoryMessage, projectAssistantMessage, projectInboxMessage, assistantMessageId } from '../src/sessions/assistant-message.ts'

test('decoded history projections retain public text and raw-line message identity', (): void => {
  const line = JSON.stringify({
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'private' },
      { type: 'text', text: 'answer' },
    ],
    timestamp: 123,
    stopReason: 'aborted',
  })
  const decoded = decodeHistoryMessage(line)
  assert.equal(projectInboxMessage(decoded), null)
  assert.deepEqual(projectAssistantMessage(decoded), { text: 'answer', at: 123, interrupted: true })
  assert.notEqual(assistantMessageId(line, { taskId: 'task' }), assistantMessageId(` ${line}`, { taskId: 'task' }))
  assert.throws(() => decodeHistoryMessage('{'))
})
