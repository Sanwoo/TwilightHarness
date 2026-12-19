#!/usr/bin/env node
/** Dependency license gate: permit reviewed permissive/weak-copyleft licenses and explicit package exceptions. */
import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Accept an SPDX expression using token evaluation with AND binding tighter than OR and explicit parentheses. */
export const licenseAllowed = (expression, allowed) => {
  if (typeof expression !== 'string' || !expression.trim()) return false
  const tokens = []
  const source = expression.trim()
  let index = 0
  while (index < source.length) {
    if (/\s/u.test(source[index])) {
      index++
      continue
    }
    if (source[index] === '(' || source[index] === ')') {
      tokens.push(source[index])
      index++
      continue
    }
    const match = /^[A-Za-z0-9][A-Za-z0-9.+-]*/u.exec(source.slice(index))
    if (!match) return false
    tokens.push(match[0])
    index += match[0].length
  }
  if (tokens.length === 0) return false
  const allowedSet = allowed instanceof Set ? allowed : new Set(allowed)
  let cursor = 0
  const peek = () => tokens[cursor]
  const parseAtom = () => {
    const token = peek()
    if (token === '(') {
      cursor++
      const value = parseOr()
      if (peek() !== ')') throw new Error('Unbalanced SPDX parentheses')
      cursor++
      return value
    }
    if (token === undefined || token === ')' || token === 'AND' || token === 'OR') throw new Error('Malformed SPDX expression')
    cursor++
    if (peek() === 'WITH') {
      cursor++
      const exception = peek()
      if (exception === undefined || exception === '(' || exception === ')' || exception === 'AND' || exception === 'OR') throw new Error('Malformed SPDX exception')
      cursor++
      return allowedSet.has(`${token} WITH ${exception}`)
    }
    return allowedSet.has(token)
  }
  const parseAnd = () => {
    let value = parseAtom()
    while (peek() === 'AND') {
      cursor++
      const right = parseAtom()
      value = value && right
    }
    return value
  }
  const parseOr = () => {
    let value = parseAnd()
    while (peek() === 'OR') {
      cursor++
      const right = parseAnd()
      value = value || right
    }
    return value
  }
  try {
    const result = parseOr()
    return cursor === tokens.length && result
  } catch {
    return false
  }
}

/** Validate reviewed license exceptions and allowed SPDX identifiers before evaluating dependencies. */
export const validateLicensePolicy = (policy) => {
  if (!policy || typeof policy !== 'object') throw new Error('Invalid license policy: expected an object')
  if (!Array.isArray(policy.allowed) || policy.allowed.length === 0 || policy.allowed.some((license) => typeof license !== 'string' || !license.trim()))
    throw new Error('Invalid license policy: allowed must be a non-empty array of SPDX identifiers')
  const exceptions = policy.reviewedExceptions ?? []
  if (!Array.isArray(exceptions)) throw new Error('Invalid license policy: reviewedExceptions must be an array')
  for (const [index, entry] of exceptions.entries()) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.license !== 'string' ||
      !entry.license.trim() ||
      typeof entry.packagePattern !== 'string' ||
      !entry.packagePattern.trim() ||
      typeof entry.reason !== 'string' ||
      !entry.reason.trim() ||
      typeof entry.cleanup !== 'string' ||
      !entry.cleanup.trim()
    )
      throw new Error(`Invalid license policy exception at index ${index} (license, packagePattern, reason and cleanup are required)`)
    try {
      new RegExp(entry.packagePattern, 'u')
    } catch {
      throw new Error(`Invalid license policy exception at index ${index}: invalid packagePattern regex`)
    }
  }
}

/** Evaluate pnpm license groups against the repository policy and return violations plus used exceptions. */
export const evaluateLicenses = (groups, policy) => {
  validateLicensePolicy(policy)
  const violations = []
  const usedExceptions = new Set()
  const allowed = new Set(policy.allowed)
  for (const [license, rows] of Object.entries(groups)) {
    for (const row of rows) {
      if (licenseAllowed(license, allowed)) continue
      const exception = (policy.reviewedExceptions ?? []).find((entry) => entry.license === license && new RegExp(entry.packagePattern, 'u').test(row.name))
      if (exception) {
        usedExceptions.add(`${exception.license}::${exception.packagePattern}`)
        continue
      }
      violations.push({ license, name: row.name, versions: row.versions })
    }
  }
  return { violations, usedExceptions, allowedExpressions: Object.keys(groups).filter((expression) => licenseAllowed(expression, allowed)) }
}

const main = () => {
  const policyPath = join(repoRoot, 'scripts/license-policy.json')
  const policy = JSON.parse(readFileSync(policyPath, 'utf8'))
  const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
  const groups = JSON.parse(execFileSync(pnpm, ['licenses', 'list', '--json'], { cwd: repoRoot, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 32 * 1024 * 1024 }))
  const result = evaluateLicenses(groups, policy)
  console.log(`License check scanned ${Object.values(groups).flat().length} package entries across ${Object.keys(groups).length} license expressions`)
  for (const key of [...result.usedExceptions].sort()) console.log(`- reviewed exception: ${key}`)
  if (result.violations.length) {
    console.error(`License check failed with ${result.violations.length} unreviewed license(s):`)
    for (const row of result.violations) console.error(`- ${row.name}@${row.versions.join(',')} (${row.license})`)
    process.exit(1)
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main()
