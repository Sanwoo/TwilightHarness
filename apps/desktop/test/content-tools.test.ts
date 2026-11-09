import assert from 'node:assert/strict'
import { test } from 'node:test'
import { executeContentTool } from '../src/tools/pi-content-tools.ts'
import { fixture } from './fixtures/pi.ts'

test('content tools return structured values without interpreting JSON-shaped text', async (): Promise<void> => {
  const f = await fixture()
  const result = executeContentTool(
    'read_text',
    { fileId: 'file', offset: 0, length: 20 },
    {
      resources: f.resources,
      task: f.current(),
      allowedInputs: ['file'],
      blob: (text) => f.resources.writeArtifact({ ...f.resources.scope, projectId: f.current().projectId }, Buffer.from(text)),
      corrections: 0,
      correctionLimit: 2,
    },
  )
  assert.equal(typeof result.output.value, 'object')
  assert.deepEqual(result.sources, ['file'])
})
