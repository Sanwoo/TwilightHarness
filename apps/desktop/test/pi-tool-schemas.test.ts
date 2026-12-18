import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compile } from '@earendil-works/pi-schema'
import { webToolSchemas } from '@workspace/shared/capabilities'
import { workspaceToolSchemas } from '@workspace/shared/resources'
import { piToolSchemas } from '@workspace/shared/tasks'

test('all tool schemas compile under pi-schema and representative arguments validate', (): void => {
  const groups = { piToolSchemas, workspaceToolSchemas, webToolSchemas }
  for (const [group, schemas] of Object.entries(groups)) {
    for (const [name, schema] of Object.entries(schemas)) {
      assert.doesNotThrow(() => compile(schema, { coerce: true }), `${group}.${name}`)
    }
  }

  const read = compile(workspaceToolSchemas.read, { coerce: true })
  assert.equal(read.check({ file_path: 'notes.txt' }), true)
  assert.equal(read.check({ file_path: 'notes.txt', offset: 0 }), false)
  assert.equal(read.errors({ file_path: 'notes.txt', offset: 0 }).length > 0, true)
})
