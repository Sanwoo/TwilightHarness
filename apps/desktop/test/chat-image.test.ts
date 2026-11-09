import assert from 'node:assert/strict'
import { test } from 'node:test'
import { imageFacts, ImageAttachmentError } from '../src/resources/attachments/chat-image.ts'

test('WebP probing respects chunk bounds and skips padded metadata chunks', (): void => {
  const bytes = Buffer.alloc(40)
  bytes.write('RIFF', 0)
  bytes.writeUInt32LE(32, 4)
  bytes.write('WEBP', 8)
  bytes.write('JUNK', 12)
  bytes.writeUInt32LE(1, 16)
  bytes.write('VP8X', 22)
  bytes.writeUInt32LE(10, 26)
  bytes.writeUIntLE(6, 34, 3)
  bytes.writeUIntLE(4, 37, 3)
  assert.deepEqual(imageFacts(bytes), { mediaType: 'image/webp', width: 7, height: 5 })
  assert.throws(
    () => imageFacts(bytes.subarray(0, 30)),
    (error: unknown): boolean => error instanceof ImageAttachmentError && error.code === 'INVALID_IMAGE',
  )
})
