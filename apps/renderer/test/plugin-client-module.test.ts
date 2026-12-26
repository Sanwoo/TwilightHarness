import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BuiltinCatalog } from '@workspace/shared/capabilities'
import { loadPluginClient } from '../src/plugins/plugin-client-module.ts'

test('builtin client loader rejects external client entries and accepts absent entries', async () => {
  await assert.rejects(
    loadPluginClient({ id: 'general', version: '1', clientEntry: 'unapproved/client.js', settings: [], resources: [] } as unknown as BuiltinCatalog[number]),
    /External plugin client modules cannot run/,
  )
  const empty = await loadPluginClient({ id: 'general', version: '1', settings: [], resources: [] } as unknown as BuiltinCatalog[number])
  assert.equal(typeof empty.activate({} as never).dispose, 'function')
})
