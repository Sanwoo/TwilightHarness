import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPiFixture } from './fixtures/pi.ts'
import { createPiBroker } from '../src/execution/agent/pi-broker.ts'
import { createPiRuntimeHost, releasePiAgent } from '../src/execution/runtime/pi-agent-runtime.ts'
import { createFakeModel } from '../src/execution/models/pi-model.ts'
import { parsePiTranscript } from '../src/execution/agent/pi-recovery.ts'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { TaskState } from '@workspace/shared/tasks'

test('a fresh Agent resumes a paused Turn without submitting its user input again', async (): Promise<void> => {
  const f = await createPiFixture()
  let paused: Promise<void> | undefined
  const broker = createPiBroker({ resources: f.resources, task: f.current(), admit: async (): Promise<void> => {}, signal: f.abort.signal })
  await createPiRuntimeHost({
    mode: 'fake',
    signal: f.abort.signal,
    request: broker.handle,
    stream: createFakeModel([{ text: 'Uncommitted preview', waitForAbort: true }]),
    partial: (): void => {
      paused ??= f.resources
        .updateTask(f.current().taskId, (state) => ({ ...state, phase: 'paused' }))
        .then((): void => {
          f.abort.abort()
        })
    },
  }).run()
  await paused
  await broker.close()
  const checkpoint = f.current()
  assert.equal(checkpoint.phase, 'paused')
  assert.equal(checkpoint.agent!.execution!.outcome, undefined)
  const userMessages = (state: TaskState): AgentMessage[] =>
    parsePiTranscript(
      `[${state.messages
        .map((ref) => f.resources.readArtifact(state.projectId, ref))
        .join('')
        .trim()
        .split('\n')
        .join(',')}]`,
    ).filter(
      (message) => message.role === 'user' && !('source' in message && message.source && typeof message.source === 'object' && 'kind' in message.source && message.source.kind === 'skill-catalog'),
    )
  const inputs = userMessages(checkpoint)
  assert.equal(inputs.length, 1)
  releasePiAgent(checkpoint.agent!.sessionId)

  await f.resources.updateTask(checkpoint.taskId, (state) => ({ ...state, phase: 'running', attempt: state.attempt + 1 }))
  const resumed = new AbortController()
  const restored = createPiBroker({ resources: f.resources, task: f.current(), admit: async (): Promise<void> => {}, signal: resumed.signal })
  let requestedInputs: AgentMessage[] = []
  try {
    await createPiRuntimeHost({
      mode: 'fake',
      signal: resumed.signal,
      request: restored.handle,
      partial: (): void => {},
      stream: createFakeModel([
        {
          text: 'Resumed reply',
          inspect: (context): void => {
            requestedInputs = context.messages.filter(
              (message) =>
                message.role === 'user' && !('source' in message && message.source && typeof message.source === 'object' && 'kind' in message.source && message.source.kind === 'skill-catalog'),
            )
          },
        },
      ]),
    }).run()
    const saved = f.current()
    assert.deepEqual(requestedInputs, inputs)
    assert.deepEqual(userMessages(saved), inputs)
    assert.equal(saved.agent!.sessionId, checkpoint.agent!.sessionId)
    assert.equal(saved.agent!.execution!.turnId, checkpoint.agent!.execution!.turnId)
    assert.equal(saved.phase, 'completed')
  } finally {
    await restored.close()
    releasePiAgent(checkpoint.agent!.sessionId)
  }
})
