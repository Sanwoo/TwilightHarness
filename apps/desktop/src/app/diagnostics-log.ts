/**
 * Module: app/diagnostics-log
 * Responsibility: bounded JSONL diagnostic log with fixed redacted fields and size rotation.
 * Boundary: output directory owned by main; accepts only allowlisted scalar fields.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

const allowedKeys = ['domainCategory', 'operation', 'code', 'status', 'phase', 'durationMs', 'count'] as const
type LogKey = (typeof allowedKeys)[number]

/** Allowed diagnostic log fields; arbitrary payloads, paths and messages are intentionally not accepted. */
export type DiagnosticLogFields = Partial<Record<LogKey, string | number | boolean>>

export interface DifferentialLogOptions {
  directory: string
  maxBytes?: number
  maxFiles?: number
  clock?: () => Date
}

export interface DiagnosticLog {
  write: (level: 'info' | 'warn' | 'error', event: string, fields?: DiagnosticLogFields) => void
  recent: (limit?: number) => unknown[]
}

/** Sanitize arbitrary scalar values to bounded tokens or numbers before they enter local diagnostics. */
export const diagnosticValue = (value: string | number | boolean, maxLength = 120): string | number | boolean => {
  if (typeof value === 'number' || typeof value === 'boolean') return value
  return /^[a-zA-Z0-9._:-]+$/u.test(value) ? value.slice(0, maxLength) : 'redacted'
}

/** Create one bounded JSONL log file under a main-owned directory; logging failures never interrupt the app. */
export const createDiagnosticLog = (options: DifferentialLogOptions): DiagnosticLog => {
  const maxBytes = options.maxBytes ?? 1024 * 1024
  const maxFiles = options.maxFiles ?? 3
  const clock = options.clock ?? ((): Date => new Date())
  const path = join(options.directory, 'main.jsonl')
  const rotate = (): void => {
    for (let index = maxFiles - 1; index >= 1; index--) {
      const from = index === 1 ? path : `${path}.${index - 1}`
      const to = `${path}.${index}`
      if (existsSync(from)) renameSync(from, to)
    }
  }
  const recent = (limit = 200): unknown[] => {
    const rows: unknown[] = []
    for (let index = maxFiles; index >= 0; index--) {
      const file = index === 0 ? path : `${path}.${index}`
      if (!existsSync(file)) continue
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue
        try {
          rows.push(JSON.parse(line))
        } catch {
          /* Ignore a torn final frame; the diagnostic bundle remains bounded and valid. */
        }
      }
    }
    return rows.slice(-limit)
  }
  return {
    write: (level, event, fields = {}): void => {
      try {
        mkdirSync(options.directory, { recursive: true })
        const entry: Record<string, unknown> = {
          at: clock().toISOString(),
          level,
          event: diagnosticValue(event, 80),
          ...Object.fromEntries(allowedKeys.flatMap((key) => (fields[key] === undefined ? [] : [[key, diagnosticValue(fields[key]!)]]))),
        }
        const line = `${JSON.stringify(entry)}\n`
        if (existsSync(path) && statSync(path).size + Buffer.byteLength(line) > maxBytes) rotate()
        appendFileSync(path, line, { mode: 0o600 })
      } catch {
        /* Diagnostics must not create a failure loop. */
      }
    },
    recent,
  }
}
