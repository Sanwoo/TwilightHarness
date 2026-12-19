#!/usr/bin/env node
/** Shared-logic microbenchmarks: deterministic, dependency-free timing with baseline comparison. */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { canonicalJson, snapshotJsonValue } from '../../packages/shared/dist/common/index.js'
import { resolveCronOccurrence, resolveDailyOccurrence } from '../../packages/shared/dist/schedules/index.js'
import { measure } from './measure.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const baselinePath = join(repoRoot, 'scripts/benchmark-baseline.json')
const reportPath = join(repoRoot, 'coverage/benchmark-shared.json')

export { measure }

const scenarios = () => {
  const accepted = Date.parse('2026-01-02T00:00:00Z')
  const cron = { id: 'cron', title: 'Cron', prompt: 'Prompt', kind: 'cron', expression: '*/5 * * * *', timeZone: 'UTC', scheduledAt: '2026-01-01T00:00:00.000Z' }
  const daily = { id: 'daily', title: 'Daily', prompt: 'Prompt', kind: 'daily', time: '09:30:00.000', timeZone: 'America/New_York', scheduledAt: '2026-01-01T14:30:00.000Z' }
  const largeSnapshot = {
    conversationId: 'conversation',
    turns: Array.from({ length: 2000 }, (_, index) => ({ id: `turn-${index}`, role: index % 2 ? 'assistant' : 'user', text: `message-${index}`, at: accepted + index * 1000 })),
  }
  return {
    'schedule-cron-200': () => {
      for (let index = 0; index < 200; index++) resolveCronOccurrence(cron, accepted + index * 300_000)
    },
    'schedule-daily-dst-500': () => {
      for (let index = 0; index < 500; index++) resolveDailyOccurrence(daily, accepted + index * 86_400_000)
    },
    'canonical-json-2000-turns-x50': () => {
      for (let index = 0; index < 50; index++) canonicalJson(largeSnapshot)
    },
    'snapshot-json-2000-turns-x50': () => {
      for (let index = 0; index < 50; index++) snapshotJsonValue(largeSnapshot)
    },
  }
}

/** Run all scenarios and compare against the committed baseline for this platform with an explicit tolerance ratio. */
export const runBenchmarks = ({
  samples,
  warmup,
  updateBaseline = false,
  platform = process.platform,
  arch = process.arch,
  nodeVersion = process.version,
  environment = 'local',
  now = new Date(),
} = {}) => {
  const platformKey = `${platform}-${arch}`
  const stored = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : undefined
  const baseline = stored?.baselines ? stored : undefined
  const results = {}
  for (const [name, run] of Object.entries(scenarios())) results[name] = measure(run, { ...(samples ? { samples } : {}), ...(warmup ? { warmup } : {}) })
  const tolerance = baseline?.toleranceRatio ?? 2.5
  if (updateBaseline) {
    const next = {
      version: 2,
      toleranceRatio: tolerance,
      baselines: {
        ...(baseline?.baselines ?? {}),
        [platformKey]: { nodeVersion, environment, recordedAt: now.toISOString(), shared: results },
      },
    }
    writeFileSync(baselinePath, `${JSON.stringify(next, null, 2)}\n`)
  }
  const platformBaseline = baseline?.baselines?.[platformKey]
  const compared = Boolean(platformBaseline && !updateBaseline)
  const violations = compared
    ? Object.entries(results).flatMap(([name, result]) => {
        const expected = platformBaseline.shared?.[name]?.medianMs
        return typeof expected === 'number' && result.medianMs > expected * tolerance
          ? [`${name}: ${result.medianMs}ms exceeds ${platformKey} baseline ${expected}ms x ${tolerance}`]
          : []
      })
    : []
  return { results, tolerance, platform: platformKey, nodeVersion, environment, compared, violations, baselineUpdated: updateBaseline }
}

const main = () => {
  const environmentArg = process.argv.find((argument) => argument.startsWith('--environment='))
  const environment = environmentArg ? environmentArg.slice('--environment='.length) || 'local' : 'local'
  const result = runBenchmarks({
    updateBaseline: process.argv.includes('--update-baseline'),
    samples: process.argv.includes('--quick') ? 1 : undefined,
    environment,
  })
  mkdirSync(dirname(reportPath), { recursive: true })
  writeFileSync(
    reportPath,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        platform: result.platform,
        nodeVersion: result.nodeVersion,
        environment: result.environment,
        compared: result.compared,
        tolerance: result.tolerance,
        results: result.results,
      },
      null,
      2,
    )}\n`,
  )
  for (const [name, row] of Object.entries(result.results)) console.log(`${name}: median ${row.medianMs}ms (min ${row.minMs}ms, max ${row.maxMs}ms, n=${row.samples})`)
  if (result.baselineUpdated) console.log(`Benchmark baseline updated for ${result.platform} (${result.nodeVersion})`)
  else if (!result.compared) console.log(`No committed baseline for ${result.platform} (${result.nodeVersion}); report only. Record one with --update-baseline on this platform.`)
  if (result.violations.length) {
    console.error(`Shared benchmark failed with ${result.violations.length} regression(s):`)
    for (const violation of result.violations) console.error(`- ${violation}`)
    process.exit(1)
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main()
