/**
 * Module: app/diagnostics
 * Responsibility: bounded local counters, startup marks, error history and redacted diagnostic bundle export.
 * Boundary: main-only composition; never records prompts, credentials, full paths or raw external errors.
 */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { createDiagnosticLog, diagnosticValue, type DiagnosticLog, type DifferentialLogOptions } from './diagnostics-log.ts'

export interface ExporterStatistics {
  enabled: boolean
  pending: number
  delivered: number
  failed: number
  dropped: number
}

export interface DiagnosticState {
  appPhase: string
  runtimePhase: string
  profileReady: boolean
  activeSchedules: number
}

export interface DiagnosticsOptions {
  appVersion: string
  platform: NodeJS.Platform
  arch: string
  release: string
  versions: { electron: string; node: string; chrome: string }
  logDirectory: string
  log?: Omit<DifferentialLogOptions, 'directory'>
  clock?: () => Date
  exporterStats?: () => ExporterStatistics
  state?: () => DiagnosticState
}

export interface DiagnosticErrorRow {
  at: string
  domainCategory: string
  code: string
  operation: string
}

export interface DiagnosticSnapshot {
  schemaVersion: 1
  generatedAt: string
  versions: DiagnosticsOptions['versions'] & { app: string }
  platform: { platform: NodeJS.Platform; arch: string; release: string }
  state: DiagnosticState
  startup: Record<string, number>
  counters: Record<string, number>
  exporter: ExporterStatistics
  recentErrors: DiagnosticErrorRow[]
}

export interface Diagnostics {
  mark: (name: string, elapsedMs?: number) => void
  recordError: (input: { domainCategory?: string; code: string; operation: string }) => void
  recordIpcFailure: (kind: 'rejected' | 'failed', channel: string) => void
  increment: (name: string, amount?: number) => void
  snapshot: () => DiagnosticSnapshot
  exportBundle: (targetPath: string) => DiagnosticSnapshot
}

const emptyState: DiagnosticState = { appPhase: 'unknown', runtimePhase: 'unknown', profileReady: false, activeSchedules: 0 }
const emptyExporter: ExporterStatistics = { enabled: false, pending: 0, delivered: 0, failed: 0, dropped: 0 }
const maxRecentErrors = 50

/** Write one atomic redacted bundle containing the snapshot and bounded recent log rows. */
const writeDiagnosticBundle = (targetPath: string, snapshot: DiagnosticSnapshot, log: DiagnosticLog): DiagnosticSnapshot => {
  const data = { snapshot, logs: log.recent(200) }
  mkdirSync(dirname(targetPath), { recursive: true })
  const temporary = `${targetPath}.tmp`
  writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
  renameSync(temporary, targetPath)
  return snapshot
}

/** Create a bounded, redacted diagnostics collector for the main process. */
export const createDiagnostics = (options: DiagnosticsOptions): Diagnostics => {
  const clock = options.clock ?? ((): Date => new Date())
  const startedAt = performance.now()
  const log = createDiagnosticLog({ directory: options.logDirectory, ...options.log })
  const startup: Record<string, number> = {}
  const counters: Record<string, number> = { ipcRejected: 0, ipcFailed: 0 }
  const recentErrors: DiagnosticErrorRow[] = []
  const snapshot = (): DiagnosticSnapshot => ({
    schemaVersion: 1,
    generatedAt: clock().toISOString(),
    versions: { app: options.appVersion, ...options.versions },
    platform: { platform: options.platform, arch: options.arch, release: options.release },
    state: options.state?.() ?? emptyState,
    startup: { ...startup },
    counters: { ...counters },
    exporter: options.exporterStats?.() ?? emptyExporter,
    recentErrors: [...recentErrors],
  })
  const mark = (name: string, elapsedMs = performance.now() - startedAt): void => {
    startup[diagnosticValue(name, 40) as string] = Math.round(elapsedMs)
    log.write('info', 'startup.mark', { phase: name, durationMs: Math.round(elapsedMs) })
  }
  const recordError: Diagnostics['recordError'] = ({ domainCategory = 'internal', code, operation }): void => {
    const row: DiagnosticErrorRow = {
      at: clock().toISOString(),
      domainCategory: diagnosticValue(domainCategory, 40) as string,
      code: diagnosticValue(code, 80) as string,
      operation: diagnosticValue(operation, 80) as string,
    }
    recentErrors.push(row)
    if (recentErrors.length > maxRecentErrors) recentErrors.shift()
    counters.recordedErrors = (counters.recordedErrors ?? 0) + 1
    log.write('error', 'error.recorded', { domainCategory: row.domainCategory, code: row.code, operation: row.operation })
  }
  const recordIpcFailure: Diagnostics['recordIpcFailure'] = (kind, channel): void => {
    const key = kind === 'rejected' ? 'ipcRejected' : 'ipcFailed'
    counters[key] = (counters[key] ?? 0) + 1
    recentErrors.push({ at: clock().toISOString(), domainCategory: 'ipc', code: kind, operation: diagnosticValue(channel, 80) as string })
    if (recentErrors.length > maxRecentErrors) recentErrors.shift()
    log.write('warn', 'ipc.failure', { domainCategory: 'ipc', code: kind, operation: channel })
  }
  const increment: Diagnostics['increment'] = (name, amount = 1): void => {
    const key = diagnosticValue(name, 40) as string
    counters[key] = (counters[key] ?? 0) + amount
  }
  return {
    mark,
    recordError,
    recordIpcFailure,
    increment,
    snapshot,
    exportBundle: (targetPath): DiagnosticSnapshot => writeDiagnosticBundle(targetPath, snapshot(), log),
  }
}

/** Format a short safe summary for the native diagnostics dialog. */
export const formatDiagnosticSummary = (snapshot: DiagnosticSnapshot): string => {
  const startup = Object.entries(snapshot.startup)
    .map(([name, elapsed]) => `${name} ${elapsed}ms`)
    .join(' · ')
  const exporter = snapshot.exporter
  return [
    `应用 ${snapshot.versions.app} · Electron ${snapshot.versions.electron} · Node ${snapshot.versions.node}`,
    `平台 ${snapshot.platform.platform}/${snapshot.platform.arch} · ${snapshot.platform.release}`,
    `状态 app=${snapshot.state.appPhase} runtime=${snapshot.state.runtimePhase} profileReady=${snapshot.state.profileReady} schedules=${snapshot.state.activeSchedules}`,
    `启动 ${startup || 'n/a'}`,
    `计数 ${
      Object.entries(snapshot.counters)
        .map(([key, value]) => `${key}=${value}`)
        .join(' ') || 'n/a'
    }`,
    `OTLP enabled=${exporter.enabled} pending=${exporter.pending} delivered=${exporter.delivered} failed=${exporter.failed} dropped=${exporter.dropped}`,
    `最近错误 ${snapshot.recentErrors.length} 条`,
  ].join('\n')
}
