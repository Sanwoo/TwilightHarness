import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ConversationHistoryRequest } from '@workspace/shared/resources'
import { createConversationReaderController } from '../src/workbench/conversation/conversation-history-controller.ts'

const input: ConversationHistoryRequest = {
  scopeId: 'scope',
  generation: 'generation',
  projectId: 'project',
  conversationId: 'conversation',
  taskId: 'task',
  taskVersion: 1,
}

test('reader controller exposes an explicit snapshot and notifies subscribers', () => {
  const controller = createConversationReaderController({ initialKey: 'key', initialEnabled: true })
  const seen: boolean[] = []
  const unsubscribe = controller.subscribe(() => seen.push(controller.getSnapshot().following))
  assert.deepEqual(controller.getSnapshot(), { key: 'key', busy: true, error: '', following: true })
  controller.setViewport(null)
  controller.start({ key: 'key', input, enabled: true, visible: true })
  assert.equal(controller.attachVisibility({ key: 'key', input, enabled: false, visible: false }), undefined)
  controller.pause()
  assert.equal(controller.getSnapshot().following, false)
  assert.deepEqual(seen, [false])
  controller.stop()
  unsubscribe()
})
