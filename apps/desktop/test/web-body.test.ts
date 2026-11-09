import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Response } from 'undici'
import { readWebBody } from '../src/web/web-http.ts'
import { readBoundedBody } from '../src/web/bounded-body.ts'

test('bounded transport reads distinguish an exact limit, truncation and rejection', async (): Promise<void> => {
  const response = (): Response =>
    new Response(
      new ReadableStream<Uint8Array>({
        start: (controller): void => {
          controller.enqueue(Buffer.from('abc'))
          controller.enqueue(Buffer.from('def'))
          controller.close()
        },
      }),
    )
  assert.deepEqual(await readWebBody(response(), 6, false), { bytes: Buffer.from('abcdef'), truncated: false })
  assert.deepEqual(await readWebBody(response(), 4, true), { bytes: Buffer.from('abcd'), truncated: true })
  await assert.rejects(readWebBody(response(), 4, false), { code: 'WEB_FETCH_TOO_LARGE' })
  await assert.rejects(readWebBody(new Response('abc', { headers: { 'content-length': '20' } }), 4, true), { code: 'WEB_FETCH_TOO_LARGE' })
  const reader = response().body!.getReader()
  const overflow = new Error('listing limit')
  await assert.rejects(
    readBoundedBody(reader, 4, () => overflow),
    (error) => error === overflow,
  )
  await reader.cancel()
  reader.releaseLock()
})

test('transport errors survive a failing cancellation', async (): Promise<void> => {
  const failure = new Error('broken transport')
  const response = new Response(
    new ReadableStream<Uint8Array>({
      pull: (): never => {
        throw failure
      },
    }),
  )
  await assert.rejects(readWebBody(response, 4, true), (error) => error === failure)
})
