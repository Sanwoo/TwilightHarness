import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChildState, TaskState } from '@workspace/shared/tasks'
import { settleSubagents } from '../src/execution/agent/subagent-host-lifecycle.ts'
import { SubagentError } from '../src/execution/agent/managed-subagent-continuation.ts'
import type { SubagentHostContext } from '../src/execution/agent/subagent-host-contract.ts'

const createHarness = (options: { delivery?: 'parent' | 'caller'; ownerError?: Error; storageFailures?: number } = {}) => {
  let storageFailures = options.storageFailures ?? 0
  const sends: { requestId: string; source: { kind: string; id: string; settlement?: unknown }; content: { kind: string; text: string }[] }[] = []
  const hookEvents: { event: string; input: Record<string, unknown> }[] = []
  const turns: { requestId: string; source: { kind: string; id: string; settlement?: unknown }; content: { kind: string; text: string }[] }[] = []
  const child = {
    id: 'child-1',
    version: 1,
    attempt: 1,
    phase: 'completed',
    work: {
      parentId: 'task-1',
      subagent: { parentSessionId: 'session-root', cwd: '/workspace/project', mode: 'spawn' },
      agent: { sessionId: 'session-child' },
      activation: { id: 'activation-1', delivery: options.delivery ?? 'parent' },
      attempts: [],
    },
  } as unknown as ChildState
  let task = {
    taskId: 'task-1',
    projectId: 'project-1',
    version: 1,
    phase: 'running',
    agent: { sessionId: 'session-root' },
    children: [child],
  } as unknown as TaskState
  const resources = {
    conversations: {
      find: () => ({ id: 'session-root', latestTaskId: 'task-1', turns }),
    },
    taskControl: {
      confirmed: () => true,
      send: async (_conversationId: string, payload: { requestId: string; source: { kind: string; id: string; settlement?: unknown }; content: { kind: string; text: string }[] }) => {
        sends.push({ requestId: payload.requestId, source: payload.source, content: payload.content })
        turns.push({ requestId: payload.requestId, source: payload.source, content: payload.content })
      },
    },
    readTask: () => task,
    updateTask: async (_taskId: string, update: (saved: TaskState) => TaskState): Promise<TaskState> => {
      if (storageFailures > 0) {
        storageFailures--
        throw new Error('storage write failed')
      }
      task = update(structuredClone(task))
      return structuredClone(task)
    },
    projectSnapshot: () => undefined,
    plugins: {
      runHooks: async (event: string, input: Record<string, unknown>) => {
        hookEvents.push({ event, input })
        return { additionalContext: [], diagnostics: [], diagnosticEntries: [], executed: 1 }
      },
    },
  }
  const context = {
    resources,
    actors: { has: () => false, notify: () => {} },
    owner: () => {
      if (options.ownerError) throw options.ownerError
      return task
    },
  } as unknown as SubagentHostContext
  return {
    context,
    sends,
    hookEvents,
    turns,
    currentTask: () => task,
    settle: () => settleSubagents(context, task),
  }
}

test('SubagentStop hook runs once after settlement persistence succeeds and retries do not resend accepted notifications', async (): Promise<void> => {
  const harness = createHarness({ storageFailures: 1 })
  await assert.rejects(harness.settle(), /storage write failed/)
  assert.equal(harness.sends.length, 1, 'settlement delivery may occur before the failed persistence')
  assert.equal(harness.hookEvents.length, 0, 'SubagentStop must wait for successful settlement persistence')
  assert.equal(harness.currentTask().children[0]?.work?.activation?.notification, undefined)

  assert.equal(await harness.settle(), true)
  assert.equal(harness.sends.length, 1, 'the accepted settled turn must be verified instead of sending a duplicate message')
  assert.equal(harness.hookEvents.length, 1)
  assert.equal(harness.hookEvents[0]?.event, 'SubagentStop')
  assert.equal(harness.hookEvents[0]?.input.child_id, 'child-1')
  assert.equal(harness.currentTask().children[0]?.work?.activation?.notification, 'delivered')
  assert.equal(await harness.settle(), false, 'a notified activation is no longer pending')
  assert.equal(harness.hookEvents.length, 1)
})

test('SubagentStop hook runs once for delivered, parent-unavailable, failed and caller settlements', async (): Promise<void> => {
  const delivered = createHarness()
  assert.equal(await delivered.settle(), true)
  assert.equal(delivered.sends.length, 1)
  assert.equal(delivered.hookEvents.length, 1)
  assert.equal(delivered.currentTask().children[0]?.work?.activation?.notification, 'delivered')

  const parentUnavailable = createHarness({ ownerError: new SubagentError('PARENT_UNAVAILABLE', 'parent unavailable') })
  assert.equal(await parentUnavailable.settle(), true)
  assert.equal(parentUnavailable.sends.length, 0)
  assert.equal(parentUnavailable.hookEvents.length, 1)
  assert.equal(parentUnavailable.currentTask().children[0]?.work?.activation?.notification, 'parent-unavailable')

  const failed = createHarness({ ownerError: new Error('send failed') })
  assert.equal(await failed.settle(), true)
  assert.equal(failed.sends.length, 0)
  assert.equal(failed.hookEvents.length, 1)
  assert.equal(failed.currentTask().children[0]?.work?.activation?.notification, 'failed')

  const caller = createHarness({ delivery: 'caller' })
  assert.equal(await caller.settle(), true)
  assert.equal(caller.sends.length, 0)
  assert.equal(caller.hookEvents.length, 1)
  assert.equal(caller.currentTask().children[0]?.work?.activation?.notification, 'delivered')
})
