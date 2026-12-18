import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { cleanupJsonPartials, readJsonFile, writeJsonFile } from '../src/storage/atomic-json.ts'

test('atomic JSON replaces content, leaves no partial file and rejects malformed input', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-atomic-json-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'store.json')
  assert.equal(readJsonFile(path), undefined)
  writeJsonFile(path, { version: 1, value: 'first' })
  assert.deepEqual(readJsonFile(path), { version: 1, value: 'first' })
  writeJsonFile(path, { version: 1, value: 'second' })
  assert.deepEqual(readJsonFile(path), { version: 1, value: 'second' })
  assert.deepEqual((await readdir(directory)).sort(), ['store.json'])
  const stale = join(directory, 'store.json.00000000-0000-4000-8000-000000000000.partial')
  const unrelated = join(directory, 'store.json.tmp.partial')
  await writeFile(stale, 'stale')
  await writeFile(unrelated, 'keep')
  cleanupJsonPartials(directory, 'store')
  assert.deepEqual((await readdir(directory)).sort(), ['store.json', 'store.json.tmp.partial'])
  await writeFile(path, 'not json')
  assert.throws(() => readJsonFile(path), SyntaxError)
})

test('failed atomic JSON writes preserve the target file and remove staging files', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-atomic-json-failure-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'store.json')
  writeJsonFile(path, { version: 1, value: 'preserved' })
  const before = await readFile(path)
  const circular: Record<string, unknown> = {}
  circular.self = circular
  assert.throws(() => writeJsonFile(path, circular), TypeError)
  assert.deepEqual(await readFile(path), before)
  assert.deepEqual((await readdir(directory)).sort(), ['store.json'])
})
