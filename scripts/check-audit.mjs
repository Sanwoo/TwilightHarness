#!/usr/bin/env node
/** Dependency vulnerability gate: blocks high/critical advisories unless covered by a reviewed, unexpired exception. */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const blockedSeverities = new Set(['high', 'critical'])
const advisoryPattern = /^(?:GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}|\d+)$/iu
const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/u

const validIsoDate = (value) => {
  if (typeof value !== 'string' || !isoDatePattern.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/** Validate reviewed exception entries; malformed policy is a configuration failure, not a silent bypass. */
export const validateAuditAllowlist = (entries) => {
  if (!Array.isArray(entries)) throw new Error('Audit allowlist must be an array')
  return entries.map((entry, index) => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.advisory !== 'string' ||
      !advisoryPattern.test(entry.advisory) ||
      typeof entry.package !== 'string' ||
      !entry.package.trim() ||
      typeof entry.reason !== 'string' ||
      !entry.reason.trim() ||
      !validIsoDate(entry.reviewBy)
    )
      throw new Error(`Invalid audit allowlist entry at index ${index} (advisory, package, reason and reviewBy YYYY-MM-DD are required)`)
    return { ...entry, package: entry.package.trim(), reviewBy: entry.reviewBy }
  })
}

/** Evaluate a pnpm audit JSON report against high/critical blocking policy and reviewed allowlist entries. */
export const evaluateAudit = (report, allowlist = [], today = new Date()) => {
  if (!report || typeof report !== 'object' || !report.advisories || typeof report.advisories !== 'object' || Array.isArray(report.advisories))
    throw new Error('Audit report is invalid or unavailable')
  const entries = validateAuditAllowlist(allowlist)
  const todayKey = today.toISOString().slice(0, 10)
  const advisories = Object.entries(report.advisories)
  const used = new Set()
  const violations = []
  const expiredEntries = entries.filter((entry) => entry.reviewBy < todayKey)
  const expiredSet = new Set(expiredEntries)
  let blockingCount = 0
  for (const [key, advisory] of advisories) {
    const severity = String(advisory?.severity ?? '').toLowerCase()
    if (!blockedSeverities.has(severity)) continue
    blockingCount++
    const ids = [advisory.github_advisory_id, advisory.id, advisory.npm_advisory_id, key].filter((value) => value !== undefined && value !== null).map(String)
    const matches = entries.filter((entry) => ids.includes(entry.advisory) && entry.package === advisory.module_name)
    const active = matches.filter((entry) => entry.reviewBy >= todayKey)
    if (active.length > 0) {
      for (const entry of active) used.add(entry)
      continue
    }
    violations.push({
      id: advisory.github_advisory_id ?? ids[0] ?? 'unknown',
      package: advisory.module_name ?? 'unknown',
      severity,
      title: advisory.title ?? '',
      patched: advisory.patched_versions ?? '',
      ...(matches.length > 0 ? { reason: 'audit allowlist reviewBy date has expired' } : {}),
    })
  }
  return {
    advisoryCount: advisories.length,
    blockingCount,
    violations,
    expired: expiredEntries,
    usedAllowlist: [...used],
    unusedAllowlist: entries.filter((entry) => !used.has(entry) && !expiredSet.has(entry)),
  }
}

const main = () => {
  const allowlistPath = join(repoRoot, 'scripts/audit-allowlist.json')
  const allowlist = existsSync(allowlistPath) ? JSON.parse(readFileSync(allowlistPath, 'utf8')) : []
  const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
  const result = spawnSync(pnpm, ['audit', '--prod', '--json'], {
    cwd: repoRoot,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    maxBuffer: 64 * 1024 * 1024,
  })
  let report
  try {
    report = JSON.parse(result.stdout || '')
  } catch {
    console.error(`Audit check failed: unable to obtain valid pnpm audit JSON${result.error instanceof Error ? ` (${result.error.message})` : ''}`)
    process.exitCode = 1
    return
  }
  let evaluation
  try {
    evaluation = evaluateAudit(report, allowlist, new Date())
  } catch (error) {
    console.error(`Audit check failed: ${error instanceof Error ? error.message : 'invalid audit configuration'}`)
    process.exitCode = 1
    return
  }
  console.log(`Audit check scanned ${evaluation.advisoryCount} advisories (${evaluation.blockingCount} high/critical)`)
  for (const entry of evaluation.usedAllowlist) console.log(`- reviewed exception: ${entry.advisory} ${entry.package} until ${entry.reviewBy}`)
  for (const entry of evaluation.unusedAllowlist) console.warn(`Audit allowlist entry unused (review cleanup): ${entry.advisory} ${entry.package}`)
  for (const entry of evaluation.expired) console.error(`- expired audit allowlist entry: ${entry.advisory} ${entry.package} (reviewBy ${entry.reviewBy})`)
  if (evaluation.violations.length > 0) {
    console.error(`Audit check failed with ${evaluation.violations.length} blocking advisory(ies):`)
    for (const row of evaluation.violations)
      console.error(`- ${row.id} [${row.severity}] ${row.package}: ${row.title}${row.reason ? ` (${row.reason})` : ''}${row.patched ? `; patched ${row.patched}` : ''}`)
  }
  if (evaluation.violations.length > 0 || evaluation.expired.length > 0) process.exitCode = 1
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main()
