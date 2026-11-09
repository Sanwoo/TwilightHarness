import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SessionEntry } from '@workspace/contracts'
import { sessionWatermark } from '../src/sessions/session-watermark.ts'

const entries = (): SessionEntry[] =>
  Array.from({ length: 70 }, (_, index) => ({
    id: `session-${index}`,
    projectId: 'project',
    rootTaskId: `task-${index}`,
    taskId: `task-${index}`,
    taskVersion: 1,
    title: `Session ${index}`,
    titleSource: 'default',
    pinned: false,
    archived: false,
    order: index,
    updatedAt: 0,
    observed: '',
    seen: '',
    local: true,
    draft: false,
    blank: false,
    status: '执行中 · 等待用户',
    completion: '',
    unread: false,
    needsAttention: false,
  }))

test('session expansion uses structured attention, never translated status text', (): void => {
  const rows = entries()
  assert.equal(sessionWatermark(rows, 0), 5)
  assert.equal(sessionWatermark(rows, 12), 12)
  rows[20]!.needsAttention = true
  rows[20]!.status = 'Unrelated display label'
  assert.equal(sessionWatermark(rows, 5), 21)
  rows[49]!.unread = true
  assert.equal(sessionWatermark(rows, 5), 50)
  rows[50]!.needsAttention = true
  rows[69]!.unread = true
  assert.equal(sessionWatermark(rows, 5), 50)
})

test('current session and explicit reveal can expand beyond the automatic attention cap', (): void => {
  const rows = entries()
  assert.equal(sessionWatermark(rows, 5, 'task-60'), 61)
  assert.equal(sessionWatermark(rows, 5, undefined, 'session-69'), 70)
  assert.equal(sessionWatermark(rows, 65, 'task-2', 'session-10'), 65)
  assert.equal(sessionWatermark([], 0), 5)
})
