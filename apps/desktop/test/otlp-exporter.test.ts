import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { test } from 'node:test'
import type { AddressInfo } from 'node:net'
import type { TaskState } from '@workspace/shared/tasks'
import { createOtlpExporter, piExporterStatistics } from '../src/execution/runtime/otlp-exporter.ts'

const task = {
  taskId: 'task-1',
  projectId: 'project-1',
  version: 3,
  agent: { mode: 'fake' },
  tools: [],
  reservations: [],
  runs: [{ runId: 'run-1', actorId: 'task-1', startedAt: 1000, endedAt: 2000, status: 'ok', attempt: 1 }],
} as unknown as TaskState

const listen = async (handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<{ server: Server; endpoint: string }> => {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  return { server, endpoint: `http://127.0.0.1:${address.port}` }
}

const close = (server: Server): Promise<void> =>
  new Promise((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })

const waitFor = async (predicate: () => boolean, timeoutMs = 3000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for exporter state')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test('OTLP exporter validates explicit consent and local secure endpoints', () => {
  assert.throws(() => createOtlpExporter({ consent: 'none' as never, endpoint: 'http://127.0.0.1:4318' }), /Explicit metadata consent/)
  assert.throws(() => createOtlpExporter({ consent: 'redacted-metadata-only', endpoint: 'http://example.com:4318' }), /secure OTLP endpoint/)
  assert.throws(() => createOtlpExporter({ consent: 'redacted-metadata-only', endpoint: 'https://user:pass@example.com' }), /secure OTLP endpoint/)
  assert.throws(() => createOtlpExporter({ consent: 'redacted-metadata-only', endpoint: 'https://example.com?token=1' }), /secure OTLP endpoint/)
})

test('OTLP exporter counts delivered and failed spans while redacting identity fields', async () => {
  const received: string[] = []
  let status = 200
  const { server, endpoint } = await listen((request: IncomingMessage, response: ServerResponse) => {
    request.on('data', (chunk: Buffer) => received.push(chunk.toString('utf8')))
    request.on('end', () => {
      response.writeHead(status)
      response.end()
    })
  })
  try {
    const exporter = createOtlpExporter({ consent: 'redacted-metadata-only', endpoint })
    exporter.send(task, 'run-1')
    await waitFor(() => exporter.statistics().pending === 0)
    assert.equal(exporter.statistics().delivered, 1)
    assert.match(received.join(''), /"name":"pi\.run"/)
    assert.ok(!received.join('').includes('project-1'))
    status = 503
    exporter.send(task, 'run-1')
    await waitFor(() => exporter.statistics().pending === 0)
    assert.equal(exporter.statistics().failed, 1)
  } finally {
    await close(server)
  }
})

test('OTLP exporter counts network failures and bounded queue drops without throwing', async () => {
  const { server, endpoint } = await listen((_request: IncomingMessage, response: ServerResponse) => {
    setTimeout(() => {
      response.writeHead(200)
      response.end()
    }, 120)
  })
  try {
    const exporter = createOtlpExporter({ consent: 'redacted-metadata-only', endpoint })
    for (let index = 0; index < 10; index++) exporter.send(task, 'run-1')
    assert.equal(exporter.statistics().dropped, 2)
    assert.equal(exporter.statistics().pending, 8)
    await waitFor(() => exporter.statistics().pending === 0)
    assert.equal(exporter.statistics().delivered, 8)
    await close(server)
    const offline = createOtlpExporter({ consent: 'redacted-metadata-only', endpoint })
    offline.send(task, 'run-1')
    await waitFor(() => offline.statistics().pending === 0)
    assert.equal(offline.statistics().failed, 1)
  } finally {
    if (server.listening) await close(server)
  }
})

test('process exporter statistics use a safe disabled/default shape', () => {
  const stats = piExporterStatistics()
  assert.equal(typeof stats.enabled, 'boolean')
  assert.equal(typeof stats.pending, 'number')
  assert.equal(typeof stats.delivered, 'number')
  assert.equal(typeof stats.failed, 'number')
  assert.equal(typeof stats.dropped, 'number')
})
