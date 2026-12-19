import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createDiagnostics, formatDiagnosticSummary, type ExporterStatistics } from '../src/app/diagnostics.ts'
import { createDiagnosticLog, diagnosticValue } from '../src/app/diagnostics-log.ts'
import { notifyIpcFailure, setIpcFailureObserver } from '../src/platform/ipc/ipc-observer.ts'

const fixedClock = (): Date => new Date('2026-01-01T00:00:00.000Z')

const withTemp = (run: (directory: string) => void): void => {
  const directory = mkdtempSync(join(tmpdir(), 'twilight-diagnostics-'))
  try {
    run(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

test('diagnostic values allow bounded tokens only and redact paths, secrets and free text', () => {
  assert.equal(diagnosticValue('startup_failure'), 'startup_failure')
  assert.equal(diagnosticValue('harness:schedule:list'), 'harness:schedule:list')
  assert.equal(diagnosticValue('/Users/alice/secret.txt'), 'redacted')
  assert.equal(diagnosticValue('Bearer secret-token'), 'redacted')
  assert.equal(diagnosticValue('x'.repeat(200), 20), 'x'.repeat(20))
  assert.equal(diagnosticValue(42), 42)
  assert.equal(diagnosticValue(true), true)
})

test('diagnostic log accepts only allowlisted fields, rotates at the size cap and reads bounded rows', () => {
  withTemp((directory) => {
    const log = createDiagnosticLog({ directory, maxBytes: 260, maxFiles: 2, clock: fixedClock })
    log.write('info', 'startup.mark', { phase: 'app-ready', durationMs: 12, operation: 'safe' })
    log.write('error', 'error.recorded', { domainCategory: 'internal', code: 'secret=/etc/passwd', operation: 'app' })
    for (let index = 0; index < 6; index++) log.write('warn', 'ipc.failure', { domainCategory: 'ipc', code: 'rejected', operation: `harness:${index}` })
    const files = readdirSync(directory)
    assert.ok(files.includes('main.jsonl'))
    assert.ok(files.length <= 3)
    const rows = log.recent(100) as { event: string; domainCategory?: string; code?: string }[]
    assert.ok(rows.length > 0 && rows.length <= 100)
    assert.ok(rows.every((row) => !JSON.stringify(row).includes('secret=/etc/passwd')))
    assert.ok(rows.every((row) => !('message' in row) && !('path' in row)))
  })
})

test('diagnostics snapshot bounds error history, records IPC failures and exports a redacted bundle', () => {
  withTemp((directory) => {
    const exporter: ExporterStatistics = { enabled: true, pending: 1, delivered: 3, failed: 1, dropped: 2 }
    const diagnostics = createDiagnostics({
      appVersion: '1.2.3',
      platform: 'linux',
      arch: 'x64',
      release: '6.0.0',
      versions: { electron: '45.0.0', node: '24.0.0', chrome: '145.0.0' },
      logDirectory: join(directory, 'logs'),
      log: { clock: fixedClock },
      clock: fixedClock,
      exporterStats: () => exporter,
      state: () => ({ appPhase: 'ready', runtimePhase: 'ready', profileReady: true, activeSchedules: 2 }),
    })
    diagnostics.mark('module-loaded', 5)
    diagnostics.mark('window-ready', 120)
    diagnostics.recordError({ code: 'startup_failure', operation: 'app.startup' })
    diagnostics.recordIpcFailure('rejected', 'harness:schedule:list')
    diagnostics.recordIpcFailure('failed', 'harness:schedule:create')
    diagnostics.increment('custom', 2)
    for (let index = 0; index < 60; index++) diagnostics.recordError({ domainCategory: 'internal', code: `code-${index}`, operation: 'loop' })
    diagnostics.recordError({ domainCategory: 'storage', code: 'token=abc', operation: '/Users/alice/file' })
    const snapshot = diagnostics.snapshot()
    assert.equal(snapshot.schemaVersion, 1)
    assert.equal(snapshot.versions.app, '1.2.3')
    assert.deepEqual(snapshot.startup, { 'module-loaded': 5, 'window-ready': 120 })
    assert.equal(snapshot.state.activeSchedules, 2)
    assert.deepEqual(snapshot.exporter, exporter)
    assert.equal(snapshot.counters.ipcRejected, 1)
    assert.equal(snapshot.counters.ipcFailed, 1)
    assert.equal(snapshot.counters.custom, 2)
    assert.equal(snapshot.recentErrors.length, 50)
    assert.equal(snapshot.recentErrors[0]!.code, 'code-11')
    assert.ok(snapshot.recentErrors.some((row) => row.code === 'redacted' && row.operation === 'redacted'))
    const summary = formatDiagnosticSummary(snapshot)
    assert.match(summary, /应用 1\.2\.3 · Electron 45\.0\.0 · Node 24\.0\.0/)
    assert.match(summary, /OTLP enabled=true pending=1 delivered=3 failed=1 dropped=2/)
    const target = join(directory, 'bundle.json')
    const exported = diagnostics.exportBundle(target)
    assert.equal(exported.schemaVersion, 1)
    const raw = readFileSync(target, 'utf8')
    assert.ok(!raw.includes('/Users/alice'))
    assert.ok(!raw.includes('token=abc'))
    const bundle = JSON.parse(raw) as { snapshot: unknown; logs: unknown[] }
    assert.ok(bundle.snapshot && bundle.logs.length > 0)
  })
})

test('IPC failure observer forwards bounded notifications, isolates thrown observers and can detach', () => {
  const events: string[] = []
  setIpcFailureObserver((kind, channel) => events.push(`${kind}:${channel}`))
  try {
    notifyIpcFailure('rejected', 'harness:status')
    notifyIpcFailure('failed', 'control:submit')
    setIpcFailureObserver(() => {
      throw new Error('observer failure')
    })
    assert.doesNotThrow(() => notifyIpcFailure('failed', 'control:create'))
    setIpcFailureObserver(undefined)
    notifyIpcFailure('rejected', 'after-detach')
    assert.deepEqual(events, ['rejected:harness:status', 'failed:control:submit'])
  } finally {
    setIpcFailureObserver(undefined)
  }
})

test('diagnostics defaults remain safe without state or exporter providers', () => {
  withTemp((directory) => {
    const diagnostics = createDiagnostics({
      appVersion: '0.0.1',
      platform: 'darwin',
      arch: 'arm64',
      release: '25.0.0',
      versions: { electron: '45.0.0', node: '24.0.0', chrome: '145.0.0' },
      logDirectory: join(directory, 'logs'),
    })
    const snapshot = diagnostics.snapshot()
    assert.equal(snapshot.state.appPhase, 'unknown')
    assert.equal(snapshot.exporter.enabled, false)
    assert.deepEqual(snapshot.recentErrors, [])
  })
})
