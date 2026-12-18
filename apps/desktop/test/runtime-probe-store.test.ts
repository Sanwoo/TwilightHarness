import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openRuntimeProbeStorage } from '../src/storage/runtime-probe-store.ts'

test('runtime probe storage persists v2 checkpoints, cleans matching partials and fails closed on invalid snapshots', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-runtime-probe-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const stale = join(directory, 'shell-state.json.00000000-0000-4000-8000-000000000000.partial')
  const unrelated = join(directory, 'other.json.00000000-0000-4000-8000-000000000000.partial')
  const unrelatedSuffix = join(directory, 'shell-state.json.tmp.partial')
  await Promise.all([writeFile(stale, 'stale'), writeFile(unrelated, 'keep'), writeFile(unrelatedSuffix, 'keep')])
  const store = await openRuntimeProbeStorage(directory)
  assert.deepEqual(store.checkpoint(), { completedProbes: 0 })
  assert.deepEqual(await store.commitCheckpoint({ completedProbes: 1 }), { completedProbes: 1 })
  assert.deepEqual(store.checkpoint(), { completedProbes: 1 })
  assert.deepEqual((await readdir(directory)).sort(), ['other.json.00000000-0000-4000-8000-000000000000.partial', 'shell-state.json', 'shell-state.json.tmp.partial'])
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'shell-state.json'), 'utf8')), {
    snapshot: { version: 2, state: { checkpoint: { completedProbes: 1 } } },
  })
  const reopened = await openRuntimeProbeStorage(directory)
  assert.deepEqual(reopened.checkpoint(), { completedProbes: 1 })
  await reopened.commitCheckpoint({ completedProbes: 2 })
  await reopened.drain()

  const path = join(directory, 'shell-state.json')
  await writeFile(path, JSON.stringify({ snapshot: { version: 1, state: { checkpoint: { completedProbes: 2 } } } }))
  await assert.rejects(openRuntimeProbeStorage(directory), /Invalid stored snapshot/)
  await writeFile(path, 'not json')
  await assert.rejects(openRuntimeProbeStorage(directory), SyntaxError)
  await writeFile(path, JSON.stringify({ snapshot: { version: 2, state: { checkpoint: { completedProbes: 'bad' } } } }))
  await assert.rejects(openRuntimeProbeStorage(directory), /Invalid stored snapshot/)
})
