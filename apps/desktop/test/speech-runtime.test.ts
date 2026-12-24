import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createSpeechRuntimeState, prepareSpeechWorker, speechNativeSupport } from '../src/capabilities/speech/speech-runtime-operations.ts'

test('speech worker launch canonicalizes its configured directory', async (context): Promise<void> => {
  const unsupported = speechNativeSupport()
  if (unsupported) {
    context.skip(unsupported)
    return
  }
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-speech-runtime-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  let launch: { cwd: string; policy: { workspaceRoot: string } } | undefined
  const state = createSpeechRuntimeState({
    processes: {
      start: async (input: { cwd: string; policy: { workspaceRoot: string } }) => {
        launch = input
        throw new Error('speech-start-sentinel')
      },
    } as never,
    directory,
    verify: async () => join(directory, '.'),
    changed: (): void => {},
  })
  await assert.rejects(prepareSpeechWorker(state, new AbortController().signal), /speech-start-sentinel/)
  assert.equal(launch?.cwd, realpathSync.native(directory))
  assert.equal(launch?.policy.workspaceRoot, realpathSync.native(directory))
})
