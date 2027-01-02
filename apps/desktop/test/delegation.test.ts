import type { PiRun, PiOperation, PiReply } from '../src/execution/runtime/runtime-protocol.ts'
import { runPiScheduler } from '../src/execution/agent/pi-scheduler.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { StreamFn } from '@earendil-works/pi-agent-core'
import type { DelegateBatch } from '@workspace/shared/tasks'
import { createPiRuntimeHost, releasePiAgent } from '../src/execution/runtime/pi-agent-runtime.ts'
import { createFakeModel, type FakeStep } from '../src/execution/models/pi-model.ts'
import { createPiFixture } from './fixtures/pi.ts'

type Fixture = Awaited<ReturnType<typeof createPiFixture>>
const plan = (count = 2): DelegateBatch => ({
  tasks: Array.from({ length: count }, (_, index) => ({
    key: `child-${index}`,
    role: 'agent',
    goal: `Read input ${index}`,
    inputIds: ['file'],
    expectedOutput: 'A text reply',
    necessity: 'Independent work',
    required: true,
    dependsOn: [],
  })),
})
/** Advance a single scheduler wake with real Pi instances and only provider responses injected. */
const tick = async (f: Fixture, stream: (run: PiRun) => StreamFn): Promise<void> => {
  await runPiScheduler({
    resources: f.resources,
    task: f.current(),
    signal: f.abort.signal,
    admit: async (): Promise<void> => {},
    releasePiAgent,
    runPi: async (run: PiRun, request: (operation: PiOperation) => Promise<PiReply>, signal: AbortSignal): Promise<void> => {
      await createPiRuntimeHost({ mode: 'fake', request, signal, stream: stream(run), partial: (): void => {} }).run()
    },
  })
}
const delegate = async (f: Fixture, batch = plan()): Promise<void> => {
  await f.run([{ calls: [{ name: 'delegate_batch', args: batch }] }])
}
const childSteps = (label: string): FakeStep[] => [
  { calls: [{ name: 'read_text', args: { fileId: 'file', offset: 0, length: 20 } }] },
  { calls: [{ name: 'submit_text_draft', args: { text: label } }] },
]

test('child capacity bounds delegation at the fixed deployment limit', async (): Promise<void> => {
  const f = await createPiFixture()
  await delegate(f, plan(65))
  assert.equal(f.current().children.length, 64)
  assert.equal(f.current().delegation!.batches[0]!.rejections![0]!.code, 'ACTIVATION_LIMIT_REACHED')
})

test('concurrent child runs join and complete the parent', async (): Promise<void> => {
  const f = await createPiFixture()
  await delegate(f, plan(2))
  let release = (): void => {}
  const barrier = new Promise<void>((resolve) => {
    release = resolve
  })
  let started = 0
  await tick(f, (run): StreamFn => {
    if (!run.childId) return createFakeModel([{ calls: [{ name: 'submit_text_draft', args: { text: 'Merged child results' } }] }])
    const stream = createFakeModel(childSteps('Independent reply'))
    let first = true
    return async (model, context, options): Promise<Awaited<ReturnType<StreamFn>>> => {
      if (first) {
        first = false
        if (++started === 2) release()
        await barrier
      }
      return stream(model, context, options)
    }
  })
  assert.equal(started, 2)
  const joined = f.current()
  assert.equal(joined.phase, 'completed')
  assert.equal(joined.delegation!.batches[0]!.join!.consumed, true)
  assert.ok(joined.children.every((child): boolean => child.phase === 'completed' && !!child.work!.agent.draft))
})

test('dependent runs can read upstream results without inheriting direct source access', async (): Promise<void> => {
  const f = await createPiFixture()
  const snapshot = f.resources.snapshot()
  snapshot.projects[0]!.files.push({ ...snapshot.projects[0]!.files[0]!, id: 'other-file', name: 'other.txt' })
  f.resources.snapshot = () => structuredClone(snapshot)
  await f.resources.updateTask(f.current().taskId, (state) => ({ ...state, agent: { ...state.agent!, inputIds: ['file', 'other-file'] } }))
  const batch = plan()
  batch.tasks[1]!.dependsOn = ['child-0']
  batch.tasks[1]!.inputIds = ['other-file']
  await delegate(f, batch)
  const first = f.current().children[0]!.id
  await tick(f, (run): StreamFn => {
    if (!run.childId) return createFakeModel([{ calls: [{ name: 'submit_text_draft', args: { text: 'Merged dependency reply' } }] }])
    if (run.childId === first) return createFakeModel(childSteps('dependency output'))
    assert.equal(f.current().children[0]!.phase, 'completed')
    return createFakeModel([
      { calls: [{ name: 'read_text', args: { fileId: 'file', offset: 0, length: 20 } }] },
      {
        inspect: (context): void => {
          assert.ok(context.messages.some((message) => message.role === 'user' && JSON.stringify(message.content).includes('dependency output')))
          assert.ok(context.messages.some((message) => message.role === 'toolResult' && message.toolName === 'read_text' && message.isError))
        },
        calls: [{ name: 'submit_text_draft', args: { text: 'Dependent reply' } }],
      },
    ])
  })
  assert.ok(f.current().children.every((child): boolean => child.phase === 'completed'))
})

test('cancellation stops active child model streams', async (): Promise<void> => {
  const f = await createPiFixture()
  await delegate(f)
  let started = 0
  await tick(f, (): StreamFn =>
    createFakeModel([
      {
        waitForAbort: true,
        inspect: (): void => {
          if (++started === 2) f.abort.abort()
        },
      },
    ]),
  )
  assert.equal(started, 2)
  assert.ok(f.current().children.every((child): boolean => child.phase !== 'running'))
})
