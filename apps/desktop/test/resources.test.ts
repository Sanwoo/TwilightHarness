import { type ModelRoute } from '@workspace/shared/capabilities'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import sharp from 'sharp'
import { createImageAttachments } from '../src/resources/attachments/image-attachments.ts'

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

test('image references reject forgery and originals survive derived-cache corruption and removal', async (): Promise<void> => {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'TwilightHarness-image-cache-')))
  const cache = join(directory, 'cache/attachments')
  const images = createImageAttachments(join(directory, 'attachments/v1'), cache)
  try {
    const data = await sharp({ create: { width: 64, height: 64, channels: 3, background: 'red' } })
      .png()
      .toBuffer()
    const [saved] = await images.save('project', [{ data, mediaType: 'image/png', name: 'image.png' }])
    const { image, source } = saved!
    assert.deepEqual((await images.request(image, route)).data, data)
    const concurrent = await Promise.allSettled([images.request(image, route), images.request({ ...image, bytes: image.bytes + 1 }, route)])
    assert.equal(concurrent[0]!.status, 'fulfilled')
    assert.equal(concurrent[1]!.status, 'rejected', 'a forged reference must not reuse another caller’s verified work')
    const smaller = { ...route, imagePolicy: { maxPixels: 256, maxDimension: 16, maxBytes: 10000 } }
    const first = await images.request(image!, smaller)
    const metadata = await sharp(first.data).metadata()
    assert.equal(metadata.width, 16)
    assert.equal(metadata.height, 16)
    const files = readdirSync(join(cache, 'request-images'), { recursive: true }).map(String)
    const name = files.find((name) => name.endsWith('.json'))!.slice(0, -5)
    const path = join(cache, 'request-images', name)
    assert.deepEqual(await images.request(image!, smaller), first)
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
