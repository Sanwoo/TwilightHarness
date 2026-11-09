import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, realpathSync, statSync, writeFileSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import type { ModelRoute } from '@workspace/shared'
import { createImageAttachments } from '../src/resources/attachments/image-attachments.ts'
import { createWorkspaceFiles } from '../src/tools/workspace-tools.ts'

test('derived images reuse intact cache, rebuild corruption and survive manual cache removal', async (): Promise<void> => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'TwilightHarness-image-cache-')))
  const cache = join(directory, 'cache/attachments')
  const images = createImageAttachments(join(directory, 'attachments/v1'), cache)
  const route: ModelRoute = {
    api: 'openai-completions',
    provider: 'openai',
    id: 'test',
    name: 'Test',
    baseURL: 'https://example.invalid',
    input: ['text', 'image'],
    reasoning: false,
    contextWindow: 1000,
    maxTokens: 100,
  }
  try {
    const data = await sharp({ create: { width: 64, height: 64, channels: 3, background: 'red' } })
      .png()
      .toBuffer()
    const [saved] = await images.save('project', [{ data, mediaType: 'image/png', name: 'image.png' }])
    const { image, source } = saved!
    assert.deepEqual((await images.request(image, route)).data, data)
    assert.equal(existsSync(join(cache, 'request-images')), false, 'an unchanged original must not create a derived copy')
    const smaller = { ...route, imagePolicy: { maxPixels: 256, maxDimension: 16, maxBytes: 10000 } }
    const first = await images.request(image!, smaller)
    const files = readdirSync(join(cache, 'request-images'), { recursive: true }).map(String)
    const name = files.find((name) => name.endsWith('.json'))!.slice(0, -5)
    const path = join(cache, 'request-images', name)
    const before = statSync(path).mtimeMs
    assert.deepEqual(await images.request(image!, smaller), first)
    assert.equal(statSync(path).mtimeMs, before)
    writeFileSync(path, 'corrupt')
    assert.deepEqual(await images.request(image!, smaller), first)
    writeFileSync(`${path}.partial`, 'temporary')
    rmSync(join(cache, 'request-images'), { recursive: true })
    assert.equal(existsSync(join(cache, 'request-images')), false)
    assert.deepEqual(images.read(image!).data, data)
    assert.equal(images.sourceBytes(image!, source!), data.length)
    assert.deepEqual(await images.request(image!, smaller), first)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('releasing one Session invalidates only its file observations; closing clears all', async (): Promise<void> => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'TwilightHarness-observations-')))
  const stat = statSync(directory, { bigint: true })
  const path = join(directory, 'file.txt')
  writeFileSync(path, 'first')
  const workspace = createWorkspaceFiles({
    project: () => ({
      id: 'project',
      name: 'Project',
      draft: null,
      files: [],
      permissions: { fileAccess: true, modelSend: false, browserAccess: false },
      grants: [{ id: 'grant', name: 'Grant', root: directory, active: true, device: String(stat.dev), inode: String(stat.ino) }],
    }),
    cwd: () => directory,
    setCwd: async () => {},
    preset: () => 'workspace-write',
    artifact: () => {
      throw new Error('No mutation is executed')
    },
    saveImage: async () => {
      throw new Error('No image is read')
    },
    attachment: () => undefined,
  })
  const bind = (sessionId: string) => workspace.bind({ projectId: 'project', taskId: 'task', sessionId, signal: new AbortController().signal, authorized: () => true, model: () => undefined })
  const read = async (session: string): Promise<void> => {
    const operation = bind(session)
    await operation.authorize('read', { file_path: path })
    const value = await operation.execute()
    await operation.afterExecute({ content: [], value })
  }
  const edit = (session: string): Promise<void> => bind(session).authorize('edit', { file_path: path, old_string: 'first', new_string: 'second' })
  try {
    await read('one')
    await read('two')
    await edit('one')
    workspace.releaseSession('one')
    await assert.rejects(edit('one'), { code: 'FS_NOT_OBSERVED' })
    await edit('two')
    await read('one')
    await edit('one')
    workspace.clearObservations()
    await assert.rejects(edit('two'), { code: 'FS_NOT_OBSERVED' })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
