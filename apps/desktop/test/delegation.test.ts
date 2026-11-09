import type { PiRun, PiOperation, PiReply } from '../src/execution/runtime/runtime-protocol.ts'
import { runPiScheduler } from '../src/execution/agent/pi-scheduler.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { StreamFn } from '@earendil-works/pi-agent-core'
import type { DelegateBatch } from '@workspace/shared'
import { createPiRuntimeHost, releasePiAgent } from '../src/execution/runtime/pi-agent-runtime.ts'
import { createFakeModel, type FakeStep } from '../src/execution/model/pi-model.ts'
import { fixture } from './fixtures/pi.ts'
import { actorActivations } from '../src/execution/agent/actor-activations.ts'
import { subagentHost, subagentParent } from '../src/execution/agent/subagent-host.ts'

type Fixture = Awaited<ReturnType<typeof fixture>>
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

test('child capacity bounds concurrent runs and their join completes the parent', async (): Promise<void> => {
  const f = await fixture()
  f.resources.executionSettings = () => ({ revision: 0, settings: { maxActiveSubagents: 2, maxDepth: 1 } })
  await delegate(f, plan(3))
  assert.equal(f.current().children.length, 2)
  assert.equal(f.current().delegation!.batches[0]!.rejections![0]!.code, 'ACTIVATION_LIMIT_REACHED')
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
  const f = await fixture()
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
  const f = await fixture()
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

test('root Turn Stop preserves a child and releases capacity after the first Session identity settles', async (): Promise<void> => {
  const f = await fixture()
  await f.resources.updateTask(f.current().taskId, (state) => ({ ...state, agent: { ...state.agent!, sessionId: crypto.randomUUID() } }))
  const turn = new AbortController()
  const actors = actorActivations(f.resources.scope)
  const initialSession = f.current().agent!.sessionId
  let childStarted = (): void => {}
  const started = new Promise<void>((resolve) => {
    childStarted = resolve
  })
  let finishChild = (): void => {}
  const finish = new Promise<void>((resolve) => {
    finishChild = resolve
  })
  const running = runPiScheduler({
    resources: f.resources,
    task: f.current(),
    signal: f.abort.signal,
    turnSignal: turn.signal,
    admit: async (): Promise<void> => {},
    releasePiAgent,
    runPi: async (run, request, signal): Promise<void> => {
      const stream = run.childId
        ? async (...args: Parameters<StreamFn>): Promise<Awaited<ReturnType<StreamFn>>> => {
            childStarted()
            await finish
            return createFakeModel([{ text: 'Independent child finished' }])(...args)
          }
        : createFakeModel([{ calls: [{ name: 'spawn_agent', args: { prompt: 'Independent task', delivery: 'caller' } }] }, { waitForAbort: true }])
      await createPiRuntimeHost({ mode: 'fake', request, signal, stream, partial: (): void => {} }).run()
    },
  })
  await started
  assert.notEqual(f.current().agent!.sessionId, initialSession)
  turn.abort({ kind: 'user' })
  await f.resources.updateTask(f.current().taskId, (state) => ({ ...state, phase: 'cancelled' }))
  assert.equal(f.current().children[0]!.phase, 'running')
  finishChild()
  await running
  assert.equal(f.current().children[0]!.phase, 'completed')
  assert.equal(f.current().agent!.execution!.outcome, 'aborted')
  assert.equal(actors.count(f.current()), 0)
})

test('a nested long structured result reaches its parent and the subtree releases capacity', async (): Promise<void> => {
  const f = await fixture()
  f.resources.executionSettings = () => ({ revision: 0, settings: { maxActiveSubagents: 8, maxDepth: 2 } })
  const structured = { text: 'Full "result"\n'.repeat(750) }
  const output = JSON.stringify(structured)
  const actors = actorActivations(f.resources.scope)
  let received = 0
  await tick(f, (run): StreamFn => {
    if (!run.childId) return createFakeModel([{ calls: [{ name: 'spawn_agent', args: { prompt: 'Parent', delivery: 'caller' } }] }, { text: 'Root finished' }])
    const child = f.current().children.find((row) => row.id === run.childId)!
    if (child.work!.depth === 2) return createFakeModel([{ text: output }])
    if (!child.work!.inputs?.length)
      return createFakeModel([
        { calls: [{ name: 'spawn_agent', args: { prompt: 'Grandchild', outputSchema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } } } }] },
        { text: 'Parent draft before child completion' },
      ])
    return createFakeModel([
      {
        inspect: (context): void => {
          const text = context.messages
            .filter((message) => message.role === 'user')
            .flatMap((message) => (typeof message.content === 'string' ? [message.content] : message.content.flatMap((part) => (part.type === 'text' ? [part.text] : []))))
            .find((text) => text.includes('"event":"subagent_settled"'))!
          const grandchild = f.current().children.find((child) => child.work!.depth === 2)!
          assert.deepEqual(JSON.parse(text.slice(text.indexOf('{"event":"subagent_settled"'))), {
            event: 'subagent_settled',
            childId: grandchild.id,
            attempt: grandchild.attempt,
            activationId: grandchild.work!.activation!.id,
            phase: 'completed',
            output,
            structured,
          })
          received++
        },
        text: 'Parent consumed the complete result',
      },
    ])
  })
  assert.equal(received, 1)
  const task = f.current()
  const parent = task.children.find((child) => child.work!.depth === 1)!
  const grandchild = task.children.find((child) => child.work!.depth === 2)!
  assert.ok(task.children.every((child) => child.phase === 'completed'))
  assert.equal(grandchild.work!.activation!.notification, 'delivered')
  assert.equal(parent.work!.inputs!.length, 1)
  assert.ok(f.resources.readArtifact(task.projectId, parent.work!.inputs![0]!.content).length <= 2000)
  assert.equal(actors.count(task), 0)
})

test('an interrupted parent retains its activation until its descendant result is consumed', async (): Promise<void> => {
  const f = await fixture()
  f.resources.executionSettings = () => ({ revision: 0, settings: { maxActiveSubagents: 8, maxDepth: 2 } })
  const gate = (): { promise: Promise<void>; resolve: () => void } => {
    let resolve = (): void => {}
    const promise = new Promise<void>((ready) => {
      resolve = ready
    })
    return { promise, resolve }
  }
  const parentStarted = gate()
  const descendantStarted = gate()
  const finishDescendant = gate()
  const outputSchema = { type: 'object', required: ['summary'], properties: { summary: { type: 'string' } }, additionalProperties: false }
  let descendantSignal: AbortSignal | undefined
  let received = 0
  const running = tick(f, (run): StreamFn => {
    if (!run.childId) return createFakeModel([{ calls: [{ name: 'spawn_agent', args: { prompt: 'Parent', delivery: 'caller', outputSchema } }] }, { text: 'Root finished' }])
    const child = f.current().children.find((row) => row.id === run.childId)!
    if (child.work!.depth === 2) {
      const stream = createFakeModel([{ text: 'Descendant completed independently' }])
      return async (...args): Promise<Awaited<ReturnType<StreamFn>>> => {
        descendantSignal = args[2]?.signal
        descendantStarted.resolve()
        await finishDescendant.promise
        return stream(...args)
      }
    }
    if (!child.work!.inputs?.length)
      return createFakeModel([{ calls: [{ name: 'spawn_agent', args: { prompt: 'Descendant', delivery: 'parent' } }] }, { waitForAbort: true, inspect: (): void => parentStarted.resolve() }])
    return createFakeModel([
      {
        inspect: (context): void => {
          assert.ok(context.messages.some((message) => message.role === 'user' && JSON.stringify(message.content).includes('Descendant completed independently')))
          received++
        },
        text: '{"summary":"Parent consumed the descendant result"}',
      },
    ])
  })
  await Promise.all([parentStarted.promise, descendantStarted.promise])
  const before = f.current()
  const parent = before.children.find((child) => child.work!.depth === 1)!
  const address = subagentParent(before)
  const host = subagentHost(f.resources)
  const actors = actorActivations(f.resources.scope)
  const result = host.wait(address, [parent.id], f.abort.signal)
  try {
    await host.interrupt(address, parent.id)
    await actors.drain(f.current(), parent.id)
    const waiting = f.current().children.find((child) => child.id === parent.id)!
    assert.equal(waiting.work!.agent.execution!.outcome, 'aborted')
    assert.equal(waiting.work!.agent.status, 'waiting_children')
    assert.equal(actors.parentAvailable(f.current(), parent.id), true)
    assert.equal(actors.count(f.current()), 2)
    assert.equal(descendantSignal?.aborted, false)
    finishDescendant.resolve()
    await running
    const task = f.current()
    const resumed = task.children.find((child) => child.id === parent.id)!
    const descendant = task.children.find((child) => child.work!.depth === 2)!
    assert.equal(received, 1)
    assert.equal(resumed.attempt, parent.attempt)
    assert.equal(resumed.work!.agent.sessionId, parent.work!.agent.sessionId)
    assert.equal(resumed.work!.activation!.id, parent.work!.activation!.id)
    assert.deepEqual(resumed.work!.activation!.outputSchema, outputSchema)
    assert.notEqual(resumed.work!.agent.execution!.turnId, parent.work!.agent.execution!.turnId)
    assert.equal(descendant.phase, 'completed')
    assert.equal(descendant.work!.activation!.notification, 'delivered')
    assert.equal(resumed.work!.inputs!.length, 1)
    assert.equal((await result)[0]!.phase, 'completed')
    assert.equal(actors.count(task), 0)
  } finally {
    finishDescendant.resolve()
    f.abort.abort()
    await Promise.allSettled([running, result])
  }
})
