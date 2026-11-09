import type { PiReply, PiOperation } from '../src/execution/runtime/runtime-protocol.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPiBroker, type PiBroker } from '../src/execution/agent/pi-broker.ts'
import { fixture } from './fixtures/pi.ts'

/** Execute through durable admission and keep errors as ordinary tool feedback. */
const call = async (broker: PiBroker, name: Extract<PiOperation, { kind: 'intent' }>['name'], args: unknown, id = crypto.randomUUID()): Promise<PiReply> => {
  const admitted = await broker.handle({ kind: 'intent', callId: id, name, args: JSON.stringify(args) })
  return admitted.isError || admitted.stop ? admitted : broker.handle({ kind: 'tool', callId: id })
}
test('tools reject escalation and recheck revoked file access before execution', async (): Promise<void> => {
  const f = await fixture()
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
