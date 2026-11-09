import { once } from 'node:events'
import { serve } from '@hono/node-server'
import { createApp } from '../src/app.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'

test('real HTTP health and retired routes', async (): Promise<void> => {
  const server = serve({ fetch: createApp().fetch, hostname: '127.0.0.1', port: 0 })
  try {
    if (!server.listening) await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('HTTP listener unavailable')
    const origin = `http://127.0.0.1:${address.port}`
    const response = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(5000) })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true })
    for (const path of ['/login', '/api/session', '/api/workspaces', '/api/sync/commands']) assert.equal((await fetch(`${origin}${path}`, { signal: AbortSignal.timeout(5000) })).status, 404)
  } finally {
    if (server.listening)
      await new Promise<void>((resolve, reject): void => {
        server.close((error): void => (error ? reject(error) : resolve()))
      })
  }
})
