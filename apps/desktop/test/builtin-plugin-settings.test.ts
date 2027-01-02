import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { defaultPtcSettings, defaultPtcUserSettings } from '@workspace/shared/capabilities'
import { openInboxProfile } from './fixtures/inbox.ts'

test('builtin PTC settings slot stores current user controls and rejects full legacy input', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-builtin-ptc-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const opened = await openInboxProfile(directory)
  try {
    const { resources } = opened
    assert.deepEqual(resources.builtin.readSetting(resources, 'ptc'), { revision: 0, value: defaultPtcUserSettings() })
    const full = { ...defaultPtcSettings(), executionMode: 'vm-script' as const, scriptPersistence: true, timeoutMs: 1000 }
    await assert.rejects(resources.builtin.writeSetting(resources, 'ptc', 0, full), /Invalid request or response/)
    const saved = await resources.builtin.writeSetting(resources, 'ptc', 0, { executionMode: 'vm-script', scriptPersistence: true })
    assert.deepEqual(saved, { revision: 1, value: { executionMode: 'vm-script', scriptPersistence: true } })
    assert.deepEqual(resources.executionSettings().settings.ptc, { executionMode: 'vm-script', scriptPersistence: true })
    const reset = await resources.builtin.writeSetting(resources, 'ptc', 1, defaultPtcUserSettings())
    assert.deepEqual(reset, { revision: 2, value: defaultPtcUserSettings() })
  } finally {
    await opened.close()
  }
})
