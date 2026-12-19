import { parseDto } from '@workspace/shared/common'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Type } from 'typebox'
import { openSessionJournal } from '../src/sessions/session-journal.ts'

const Schema = Type.Object({ revision: Type.Integer(), input: Type.String(), receipt: Type.String() }, { additionalProperties: false })
const validate = (value: unknown) => parseDto(Schema, value)
const initial = { revision: 0, input: '', receipt: '' }

test('session transactions append, replay atomically and recover an unfinished final frame', async (): Promise<void> => {
  const directory = mkdtempSync(join(tmpdir(), 'TwilightHarness-journal-'))
  try {
    const journal = openSessionJournal(directory)
    const store = journal.open({ session: 'session', key: 'conversation:session', initial, validate })
    await store.commit(
      0,
      (): void => {},
      () => ({ revision: 1, input: 'accepted input', receipt: 'applied' }),
    )
    const path = journal.files()[0]!
    const prefix = readFileSync(path)
    await store.commit(
      1,
      (): void => {},
      (saved) => ({ ...saved, revision: 2, receipt: 'consumed' }),
    )
    assert.ok(readFileSync(path).subarray(0, prefix.length).equals(prefix), 'committed frames are immutable')
    await store.close()
    appendFileSync(path, Buffer.from([0x28, 0xb5]))
    const reopened = openSessionJournal(directory)
    const restored = reopened.open({ session: 'session', key: 'conversation:session', initial, validate })
    assert.deepEqual(restored.read(), { revision: 2, input: 'accepted input', receipt: 'consumed' })
    await restored.commit(
      2,
      (): void => {},
      (saved) => ({ ...saved, revision: 3 }),
    )
    await restored.close()
    const final = openSessionJournal(directory)
    assert.equal(final.read(final.entries('conversation:')[0]!, validate).revision, 3)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
