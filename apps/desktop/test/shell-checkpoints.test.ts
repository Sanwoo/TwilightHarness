import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultPreferences, type StoredSnapshot } from '@workspace/contracts'
import { createShellStorage } from '../src/storage/shell-checkpoints.ts'

test('Shell acknowledges only successful writes and retains legacy v1 preferences', async (): Promise<void> => {
  const original: StoredSnapshot = { version: 1, state: { preferences: { ...defaultPreferences(), showRuntimeDetails: true }, checkpoint: { completedProbes: 2 } } }
  let disk = structuredClone(original)
  let failing = true
  const failure = new Error('Disk full')
  const shell = await createShellStorage({
    read: () => disk,
    write: (value) => {
      if (failing) throw failure
      disk = structuredClone(value)
    },
  })
  await assert.rejects(shell.commitCheckpoint({ completedProbes: 3 }), (error: unknown): boolean => error === failure)
  assert.deepEqual(shell.checkpoint(), { completedProbes: 2 })
  assert.deepEqual(disk, original)
  await assert.rejects(shell.drain(), (error: unknown): boolean => error === failure)
  failing = false
  assert.deepEqual(await shell.commitCheckpoint({ completedProbes: 3 }), { completedProbes: 3 })
  await shell.drain()
  assert.deepEqual(disk, { ...original, state: { ...original.state, checkpoint: { completedProbes: 3 } } })
  shell.checkpoint().completedProbes = 99
  assert.equal(shell.checkpoint().completedProbes, 3)
})

test('Shell serializes checkpoints, snapshots caller input, and rejects skipped sequence numbers', async (): Promise<void> => {
  const written: number[] = []
  const shell = await createShellStorage({
    read: () => undefined,
    write: (value) => {
      written.push(value.state.checkpoint.completedProbes)
    },
  })
  const input = { completedProbes: 1 }
  const first = shell.commitCheckpoint(input)
  input.completedProbes = 9
  const second = shell.commitCheckpoint({ completedProbes: 2 })
  await Promise.all([first, second])
  assert.deepEqual(written, [1, 2])
  await assert.rejects(shell.commitCheckpoint({ completedProbes: 4 }), /out of sequence/)
  await assert.rejects(shell.drain(), /out of sequence/)
  assert.deepEqual(written, [1, 2])
  await shell.commitCheckpoint({ completedProbes: 2 })
  await shell.drain()
  assert.deepEqual(written, [1, 2, 2])
})

test('Shell rejects damaged and unknown disk envelopes without overwriting them', async (): Promise<void> => {
  for (const stored of [
    null,
    {},
    { version: 2, state: { preferences: defaultPreferences(), checkpoint: { completedProbes: 0 } } },
    { version: 1, state: { preferences: defaultPreferences(), checkpoint: { completedProbes: -1 } } },
  ]) {
    let writes = 0
    await assert.rejects(
      createShellStorage({
        read: () => stored,
        write: () => {
          writes++
        },
      }),
      /Invalid stored snapshot/,
    )
    assert.equal(writes, 0)
  }
})
