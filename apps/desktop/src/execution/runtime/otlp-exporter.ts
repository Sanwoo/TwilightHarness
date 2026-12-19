import { createHmac, randomBytes } from 'node:crypto'
import type { TaskState } from '@workspace/shared/tasks'

interface OtlpOptions {
  consent: 'redacted-metadata-only'
  endpoint: string
  authorization?: string | undefined
}
interface OtlpExporter {
  send: (task: TaskState, runId: string) => void
  statistics: () => ExporterStatistics
}

/** Exporter health counters exposed only to main diagnostics; never include endpoint or authorization values. */
export interface ExporterStatistics {
  enabled: boolean
  pending: number
  delivered: number
  failed: number
  dropped: number
}

const validateOtlpEndpoint = (options: OtlpOptions): URL => {
  const url = new URL(options.endpoint)
  if (
    options.consent !== 'redacted-metadata-only' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1'))
  )
    throw new Error('Explicit metadata consent and a secure OTLP endpoint are required')
  return url
}

/** Convert fixed scalar attributes to OTLP AnyValue without accepting arbitrary caller fields. */
const otlpAttributes = (values: Record<string, string | number | boolean>): { key: string; value: { stringValue: string } | { intValue: string } | { boolValue: boolean } }[] =>
  Object.entries(values).map(([key, value]) => ({ key, value: typeof value === 'number' ? { intValue: String(value) } : typeof value === 'boolean' ? { boolValue: value } : { stringValue: value } }))

const buildRunSpans = (task: TaskState, runId: string, id: (value: string, length?: number) => string) =>
  (task.runs ?? [])
    .filter((run): boolean => run.runId === runId && run.endedAt !== undefined)
    .map((run) => {
      const requests = task.reservations?.filter((row): boolean => row.timing?.runId === run.runId) ?? []
      const tools = task.tools.filter((row): boolean => row.timing?.runId === run.runId)
      const parent = run.parentId ? task.runs?.findLast((candidate): boolean => candidate.actorId === run.parentId && candidate.startedAt <= run.startedAt) : undefined
      const agent = run.actorId === task.taskId ? task.agent : task.children.find((child): boolean => child.id === run.actorId)?.work?.agent
      return {
        traceId: id(`${task.taskId}/${task.version}`),
        spanId: id(run.runId, 16),
        ...(parent ? { parentSpanId: id(parent.runId, 16) } : {}),
        name: 'pi.run',
        kind: 1,
        startTimeUnixNano: String(BigInt(run.startedAt) * 1000000n),
        endTimeUnixNano: String(BigInt(run.endedAt!) * 1000000n),
        attributes: otlpAttributes({
          'twilight.project': id(task.projectId),
          'twilight.task': id(task.taskId),
          'twilight.version': task.version,
          'twilight.actor': id(run.actorId),
          'twilight.parent': run.parentId ? id(run.parentId) : '',
          'twilight.attempt': run.attempt,
          'twilight.mode': task.agent?.mode ?? 'unknown',
          'twilight.status': run.status,
          'twilight.requests': requests.length,
          'twilight.tools': tools.length,
          'twilight.errors': requests.filter((row): boolean => row.status === 'failed').length + tools.filter((row): boolean => !!row.isError).length,
          'twilight.unknown_usage': requests.filter((row): boolean => !row.usage).length,
          'gen_ai.usage.input_tokens': requests.reduce((sum, row): number => sum + (row.usage?.input ?? 0), 0),
          'gen_ai.usage.output_tokens': requests.reduce((sum, row): number => sum + (row.usage?.output ?? 0), 0),
          'twilight.usage_kind': task.agent?.mode === 'fake' ? 'fake-placeholder' : 'provider-reported',
          'twilight.actor_skills': JSON.stringify(agent?.capabilities?.usedSkills.map(({ name, version }) => ({ name, version })) ?? []),
          'twilight.actor_inputs': JSON.stringify(agent?.inputs?.files.map((file) => ({ id: id(file.fileId), version: file.version })) ?? []),
        }),
        status: { code: run.status === 'error' ? 2 : 1 },
      }
    })

/** Optional generic OTLP/HTTP JSON export; allowlist metadata, pseudonymize identities, never block execution. */
export const createOtlpExporter = (options: OtlpOptions): OtlpExporter => {
  const url = validateOtlpEndpoint(options)
  const salt = randomBytes(32)
  const pending = new Set<Promise<void>>()
  const counters = { delivered: 0, failed: 0, dropped: 0 }
  /** Keep relationships within this process without exporting account, device, source IDs or content hashes. */
  const id = (value: string, length = 32): string => createHmac('sha256', salt).update(value).digest('hex').slice(0, length)
  return {
    statistics: (): ExporterStatistics => ({ enabled: true, pending: pending.size, ...counters }),
    /** Drop excess observations and use a bounded network timeout; no disk queue or implicit retry. */
    send: (task, runId): void => {
      if (pending.size >= 8) {
        counters.dropped++
        return
      }
      const spans = buildRunSpans(task, runId, id)
      if (!spans.length) return
      const payload = { resourceSpans: [{ resource: { attributes: otlpAttributes({ 'service.name': 'twilight-desktop' }) }, scopeSpans: [{ scope: { name: 'twilight.pi', version: '1' }, spans }] }] }
      const job = fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-langfuse-ingestion-version': '4', ...(options.authorization ? { authorization: options.authorization } : {}) },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(1500),
        redirect: 'error',
      })
        .then(async (response): Promise<void> => {
          if (response.ok) counters.delivered++
          else counters.failed++
          await response.body?.cancel()
        })
        .catch((): void => {
          counters.failed++
        })
        .finally((): void => {
          pending.delete(job)
        })
      pending.add(job)
    },
  }
}

/** Read only an explicit process-start opt-in; invalid collector configuration never interrupts the app. */
const configuredExporter = (): OtlpExporter | undefined => {
  if (process.env.TWILIGHT_OTLP_CONSENT !== 'redacted-metadata-only' || !process.env.TWILIGHT_OTLP_ENDPOINT) return undefined
  try {
    return createOtlpExporter({ consent: 'redacted-metadata-only', endpoint: process.env.TWILIGHT_OTLP_ENDPOINT, authorization: process.env.TWILIGHT_OTLP_AUTHORIZATION })
  } catch {
    return undefined
  }
}
export const piExporter = configuredExporter()

/** Snapshot exporter health without exposing endpoint configuration or span content. */
export const piExporterStatistics = (): ExporterStatistics => piExporter?.statistics() ?? { enabled: false, pending: 0, delivered: 0, failed: 0, dropped: 0 }
