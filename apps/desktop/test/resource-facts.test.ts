import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import type { BlobRef, TaskState } from '@workspace/shared'
import { clearResourceFacts, resourceToolFacts } from '../src/resources/workspace/resource-workspace.ts'

test('tool fact LRU retains negative results, promotes reads and isolates generations', (): void => {
  const blobs = new Map<string, string>()
  let reads = 0
  const resources: Parameters<typeof resourceToolFacts>[0] = {
    scope: { scopeId: 'scope', generation: 'generation' },
    readArtifact: (_project, ref): string => {
      reads++
      return blobs.get(ref.id)!
    },
  }
  const tools = Array.from({ length: 1025 }, (_, index): TaskState['tools'][number] => {
    const value =
      index === 0
        ? {
            target: { id: 'file', grantId: 'grant', path: '/file.txt', displayPath: 'file.txt' },
            version: '1',
            offset: 1,
            lines: [{ number: 1, text: 'private body' }],
            totalLines: 1,
            truncatedByBytes: false,
            truncatedLines: false,
            next: null,
          }
        : { unrelated: index }
    const text = JSON.stringify({ text: '', stop: false, isError: false, result: { value, content: [] } })
    const result: BlobRef = { id: `result-${index}`, hash: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) }
    blobs.set(result.id, text)
    return { id: `tool-${index}`, intent: result, result }
  })
  const read = (selected: TaskState['tools']): ReturnType<typeof resourceToolFacts> => resourceToolFacts(resources, { projectId: 'project', tools: selected })
  const facts = read(tools.slice(0, 1024))
  assert.equal(reads, 1024)
  assert.equal(facts.length, 1)
  assert.ok('lines' in facts[0]!.value)
  assert.deepEqual(facts[0]!.value.lines, [], 'cached facts must not retain the private file body')
  read([tools[0]!])
  read([tools[1024]!])
  read([tools[0]!])
  assert.equal(reads, 1025, 'recently read positive entries survive eviction')
  assert.deepEqual(read([tools[1]!]), [])
  assert.equal(reads, 1026, 'the oldest negative entry is evicted')
  read([tools[1]!])
  assert.equal(reads, 1026, 'negative results are cached')
  resources.scope.generation = 'replacement'
  read([tools[0]!])
  assert.equal(reads, 1027, 'a changed generation cannot reuse old metadata')
  clearResourceFacts(resources)
  read([tools[0]!])
  assert.equal(reads, 1028, 'explicit cleanup releases the cached facts')
})
