import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPiBroker, type PiBroker } from '../src/execution/agent/pi-broker.ts'
import { parsePiTranscript } from '../src/execution/agent/pi-recovery.ts'
import { createFakeModel, piModelRoute } from '../src/execution/models/pi-model.ts'
import { createPiRuntimeHost, releasePiAgent } from '../src/execution/runtime/pi-agent-runtime.ts'
import { type PiOperation, type PiReply } from '../src/execution/runtime/runtime-protocol.ts'
import { createPiFixture } from './fixtures/pi.ts'

test('Broker batches retain durable ACKs after cancellation without repeating tool effects', { timeout: 15000 }, async (): Promise<void> => {
  const f = await createPiFixture()
  const broker = createPiBroker({ resources: f.resources, task: f.current(), admit: async (): Promise<void> => {}, signal: f.abort.signal })
  const replies = new Map<string, PiReply>()
  try {
    await createPiRuntimeHost({
      mode: 'fake',
      signal: f.abort.signal,
      stream: createFakeModel([
        {
          calls: [
            { name: 'read_text', args: { fileId: 'file', offset: 0, length: 10 } },
            { name: 'read_text', args: { fileId: 'file', offset: 10, length: 10 } },
          ],
        },
        { text: 'Finished reading' },
      ]),
      partial: (): void => {},
      request: async (operation) => {
        const result = await broker.handle(operation)
        if (operation.kind === 'tool') replies.set(operation.callId, result)
        return result
      },
    }).run()
    assert.equal(f.current().phase, 'completed')
    assert.equal(f.controls.readCount, 2)
    assert.equal(f.current().tools.length, 2)
    assert.equal(replies.size, 2)
    assert.deepEqual(f.current().usage, { requests: 2, outputTokens: 2 })
    assert.ok(f.current().reservations?.every((entry) => entry.status === 'completed' && entry.messageId && entry.response))
    f.abort.abort()
    for (const [callId, result] of replies) assert.deepEqual(await broker.handle({ kind: 'result', callId }), result)
    assert.equal(f.controls.readCount, 2, 'ACK replay must read the committed result, never execute again')
  } finally {
    await broker.close()
    releasePiAgent(f.current().agent!.sessionId)
  }
})

test('aborting a tool batch records one result per call without replaying effects', { timeout: 15000 }, async (): Promise<void> => {
  const f = await createPiFixture()
  const broker = createPiBroker({ resources: f.resources, task: f.current(), admit: async (): Promise<void> => {}, signal: f.abort.signal })
  const callIds: string[] = []
  const readText = f.resources.readText
  f.resources.readText = (project, id): string => {
    const text = readText(project, id)
    f.abort.abort()
    return text
  }
  try {
    await createPiRuntimeHost({
      mode: 'fake',
      signal: f.abort.signal,
      stream: createFakeModel([
        {
          calls: [
            { name: 'read_text', args: { fileId: 'file', offset: 0, length: 10 } },
            { name: 'read_text', args: { fileId: 'file', offset: 10, length: 10 } },
          ],
        },
      ]),
      partial: (): void => {},
      request: async (operation) => {
        if (operation.kind === 'intent') callIds.push(operation.callId)
        return broker.handle(operation)
      },
    }).run()
    const saved = f.current()
    assert.equal(saved.agent!.execution!.outcome, 'cancelled')
    assert.notEqual(saved.phase, 'running')
    assert.equal(f.controls.readCount, 1)
    assert.equal(callIds.length, 2)
    assert.equal(new Set(callIds).size, 2)
    assert.equal(saved.tools.length, 2)
    const messages = parsePiTranscript(
      `[${saved.messages
        .map((ref) => f.resources.readArtifact(saved.projectId, ref))
        .join('')
        .trim()
        .split('\n')
        .join(',')}]`,
    )
    const results = messages.filter((message) => message.role === 'toolResult')
    const executed = results.filter((result) => result.toolCallId === callIds[0])
    const aborted = results.filter((result) => result.toolCallId === callIds[1])
    assert.equal(executed.length, 1)
    assert.equal(executed[0]!.isError, false)
    assert.equal(aborted.length, 1)
    assert.equal(aborted[0]!.isError, true)
    assert.equal(
      results.some((result) => result.content.some((part) => part.type === 'text' && part.text === 'Run stopped; tool was not executed.')),
      false,
      'Pi abort results must not be duplicated by the synthetic fallback',
    )
  } finally {
    await broker.close()
    releasePiAgent(f.current().agent!.sessionId)
  }
})

test('Broker persists empty and failed boundaries as reviewable runs rather than successful completion', async (context): Promise<void> => {
  for (const failure of ['empty', 'error'] as const) {
    await context.test(failure, async (): Promise<void> => {
      const f = await createPiFixture()
      const broker = createPiBroker({ resources: f.resources, task: f.current(), admit: async (): Promise<void> => {}, signal: f.abort.signal })
      try {
        await broker.handle({ kind: 'load' })
        await broker.handle({ kind: 'step', stepId: 'step', model: piModelRoute })
        await broker.handle({ kind: 'turn', context: '', failed: failure === 'error', noProgress: failure === 'empty', stopReason: failure === 'error' ? 'error' : 'stop' })
        await broker.handle({ kind: 'settle', failed: failure === 'error' })
        const saved = f.current()
        assert.equal(saved.phase, 'requires_review')
        assert.equal(saved.agent!.completion?.verified, false)
        assert.equal(saved.runs?.at(-1)?.status, 'error')
        assert.equal(saved.agent!.status, 'idle')
      } finally {
        await broker.close()
        releasePiAgent(f.current().agent!.sessionId)
      }
    })
  }
})

/** Execute through durable admission and keep errors as ordinary tool feedback. */
const call = async (broker: PiBroker, name: Extract<PiOperation, { kind: 'intent' }>['name'], args: unknown, id: string = crypto.randomUUID()): Promise<PiReply> => {
  const admitted = await broker.handle({ kind: 'intent', callId: id, name, args: JSON.stringify(args) })
  return admitted.isError || admitted.stop ? admitted : broker.handle({ kind: 'tool', callId: id })
}

test('tools reject escalation and recheck revoked file access before execution', async (): Promise<void> => {
  const f = await createPiFixture()
  const broker = createPiBroker({ resources: f.resources, task: f.current(), admit: async (): Promise<void> => {}, signal: f.abort.signal })
  await broker.handle({ kind: 'load' })
  assert.equal((await call(broker, 'enable_tools', { names: ['network', 'export', 'install_skill'] })).isError, true)
  const admitted = await broker.handle({ kind: 'intent', callId: 'read', name: 'read_text', args: JSON.stringify({ fileId: 'file', offset: 0, length: 10 }) })
  assert.equal(admitted.isError, false)
  const snapshot = f.resources.snapshot
  f.resources.snapshot = (): ReturnType<typeof snapshot> => ({
    ...snapshot(),
    projects: snapshot().projects.map((project) => ({ ...project, permissions: { ...project.permissions, fileAccess: false } })),
  })
  assert.equal((await broker.handle({ kind: 'tool', callId: 'read' })).isError, true)
  assert.equal(f.controls.readCount, 0)
  assert.equal(f.current().phase, 'paused')
})

test('todo_write always allows multiple in_progress items without a hidden execution setting', async (): Promise<void> => {
  const f = await createPiFixture()
  const broker = createPiBroker({ resources: f.resources, task: f.current(), admit: async (): Promise<void> => {}, signal: f.abort.signal })
  try {
    await broker.handle({ kind: 'load' })
    const reply = await call(broker, 'todo_write', {
      todos: [
        { content: 'first', status: 'in_progress' },
        { content: 'second', status: 'in_progress' },
      ],
    })
    assert.equal(reply.isError, false)
    assert.deepEqual(
      f.current().agent!.todos?.map((item): string => item.status),
      ['in_progress', 'in_progress'],
    )
  } finally {
    await broker.close()
    releasePiAgent(f.current().agent!.sessionId)
  }
})

test('unknown tool effects require review without replaying the operation', async (): Promise<void> => {
  const f = await createPiFixture()
  const broker = createPiBroker({ resources: f.resources, task: f.current(), admit: async (): Promise<void> => {}, signal: f.abort.signal })
  await assert.rejects(
    createPiRuntimeHost({
      mode: 'fake',
      signal: f.abort.signal,
      partial: (): void => {},
      stream: createFakeModel([{ calls: [{ name: 'ask_user_question', args: { questions: [{ id: 'output', question: 'Which output?' }] } }] }]),
      request: async (operation: PiOperation): Promise<PiReply> => {
        const result = await broker.handle(operation)
        if (operation.kind === 'intent') throw new Error('Lost ACK')
        return result
      },
    }).run(),
    /acknowledgement/,
  )
  const restored = createPiBroker({ resources: f.resources, task: f.current(), admit: async (): Promise<void> => {}, signal: f.abort.signal })
  await assert.rejects(restored.prepare(), /Unknown tool effect/)
  assert.equal(f.current().phase, 'requires_review')
  assert.equal(f.current().control!.question_id, null)
  assert.equal(f.current().tools[0]!.recovery!.code, 'TOOL_OUTCOME_UNKNOWN')
  assert.ok(f.current().tools[0]!.result)
  assert.equal(f.current().tools[0]!.executionStartedAt, undefined)
  assert.equal(f.current().agent!.execution!.outcome, 'interrupted')
})
