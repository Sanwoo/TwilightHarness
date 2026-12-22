import type { TaskState } from '@workspace/shared/tasks'
import type { InboxSend, ConversationTurn } from '@workspace/shared/sessions'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createPiBroker } from '../src/execution/agent/pi-broker.ts'
import { createFakeModel } from '../src/execution/models/pi-model.ts'
import { createPiRuntimeHost, releasePiAgent } from '../src/execution/runtime/pi-agent-runtime.ts'
import { openInboxProfile, type InboxProfile } from './fixtures/inbox.ts'
import { createTestProject } from './fixtures/projects.ts'

interface Fixture extends InboxProfile {
  taskId: string
  current: () => TaskState
  reopen: () => Promise<InboxProfile>
}

const fixture = async (context: TestContext): Promise<Fixture> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-inbox-'))
  let profile = await openInboxProfile(directory)
  context.after(async (): Promise<void> => {
    await profile.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { project } = await createTestProject(profile.resources, directory, 'Inbox')
  const { taskId } = await profile.controller.create(project.id, { mode: 'fake', prompt: 'Initial input' })
  return {
    ...profile,
    taskId,
    current: () => profile.resources.readTask(taskId),
    reopen: async (): Promise<InboxProfile> => {
      await profile.close()
      profile = await openInboxProfile(directory)
      return profile
    },
  }
}

const input = (text: string): InboxSend => ({ id: randomUUID(), requestId: randomUUID(), source: { kind: 'user' }, content: [{ kind: 'text', text }], target: 'next-step', wakeup: true })

// Controller views expose the same committed Inbox facts that the desktop presents to the user.
const turns = async (profile: InboxProfile, taskId: string): Promise<ConversationTurn[]> =>
  (await profile.controller.view(taskId)).tasks.find((row) => row.task.task_id === taskId)!.task.conversation!.turns

test('Inbox receipt replay retains its identity without another write and rejects changed content', async (context): Promise<void> => {
  const f = await fixture(context)
  const message = input('Follow the original intent')
  const receipt = await f.controller.send(f.current().conversation!.id, message)
  const before = await turns(f, f.taskId)
  assert.deepEqual(await f.controller.send(f.current().conversation!.id, message), receipt)
  assert.deepEqual(await turns(f, f.taskId), before)
  await assert.rejects(f.controller.send(f.current().conversation!.id, { ...message, content: [{ kind: 'text', text: 'Changed intent' }] }), /identity reused/)
  await f.controller.disconnect('recover')
  assert.deepEqual(await f.controller.send(f.current().conversation!.id, message), receipt, 'a durable replay does not require a live execution')
  await assert.rejects(f.controller.send(f.current().conversation!.id, input('New intent')), /Session unavailable/)
})

test('Inbox retains a committed message and its receipt after a lost acknowledgement and Profile restart', async (context): Promise<void> => {
  const f = await fixture(context)
  const message = input('Retain this input across restart')
  const receipt = await f.controller.send(f.current().conversation!.id, message)
  const broker = createPiBroker({ resources: f.resources, task: f.current(), signal: new AbortController().signal, admit: async (): Promise<void> => {} })
  let requestId = ''
  let providerCalls = 0
  try {
    await assert.rejects(
      createPiRuntimeHost({
        mode: 'fake',
        signal: new AbortController().signal,
        partial: (): void => {},
        stream: createFakeModel([
          {
            text: 'Provider response',
            outputTokens: 7,
            inspect: (): void => {
              providerCalls++
            },
          },
        ]),
        request: async (operation) => {
          const reply = await broker.handle(operation)
          if (operation.kind === 'request') requestId = operation.requestId
          if (operation.kind === 'message' && operation.requestId) throw new Error('Lost transport acknowledgement')
          return reply
        },
      }).run(),
      /Main persistence acknowledgement failed/,
    )
  } finally {
    await broker.close()
    releasePiAgent(f.current().agent!.sessionId)
  }
  const before = f.current()
  const restored = await f.reopen()
  const row = (await turns(restored, f.taskId)).find((row) => row.id === message.id)!
  assert.equal(row.requestId, message.requestId)
  assert.ok(requestId)
  assert.equal(row.included[0]!.requestId, requestId)
  assert.ok(row.consumedAt)
  assert.deepEqual(await restored.controller.send(f.current().conversation!.id, message), receipt)
  assert.equal(f.current().usage.requests, 1, 'restoring facts never reserves another provider request')
  assert.equal(providerCalls, 1, 'a lost acknowledgement never replays the provider call')
  const saved = f.current()
  const reservation = saved.reservations!.find((entry) => entry.requestId === requestId)!
  assert.deepEqual(saved.reservations, before.reservations)
  assert.deepEqual(saved.messages, before.messages)
  assert.equal(reservation.status, 'completed')
  assert.equal(reservation.outcome, 'completed')
  assert.equal(reservation.usage!.output, 7)
  assert.ok(reservation.messageId)
  assert.ok(reservation.timing!.endedAt)
  assert.deepEqual(saved.usage, { requests: 1, outputTokens: 7 })
  assert.equal(restored.resources.readArtifact(saved.projectId, saved.agent!.draft!), 'Provider response')
  const response = restored.resources.readArtifact(saved.projectId, reservation.response!)
  assert.equal(JSON.parse(response).content[0].text, 'Provider response')
  const transcript = saved.messages.map((ref) => restored.resources.readArtifact(saved.projectId, ref)).join('')
  assert.equal(transcript.split('\n').filter((line) => line === response).length, 1)
  const commits = restored.resources
    .sessionEvents(saved.conversation!.id)
    .filter((event) =>
      event.operations.some(
        (operation) => operation.type === 'domain/event' && operation.data.namespace === 'harness.lifecycle' && operation.data.type === 'message/committed' && operation.data.attemptId === requestId,
      ),
    )
  assert.equal(commits.length, 1)
  assert.ok(commits[0]!.operations.some((operation) => operation.type === 'message/append'))
  assert.ok(
    commits[0]!.operations.some((operation) => operation.type === 'request/record'),
    'the message and completed reservation share one durable commit',
  )
})
