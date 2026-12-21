#!/usr/bin/env node
/** Patch coverage gate: changed production source lines must reach the configured line coverage floor. */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// packages/ui has no dedicated test/coverage workspace yet; keep it out of patch coverage until UI coverage lands.
const productionRoots = ['apps/desktop/src/', 'apps/renderer/src/', 'packages/shared/src/']
const bootstrapEntrypoints = new Set(['apps/desktop/src/main.ts', 'apps/desktop/src/bootstrap.ts', 'apps/desktop/src/preload.ts', 'apps/desktop/src/app/ipc/desktop-preload.ts', 'apps/renderer/src/main.tsx'])
const lcovSources = [
  'apps/desktop/coverage/lcov.info',
  'apps/renderer/coverage/unit/lcov.info',
  'apps/renderer/coverage/browser/lcov.info',
  'packages/shared/coverage/lcov.info',
]
const defaultThreshold = 90

/** Parse an LCOV report into source-file line hit maps keyed by normalized absolute path. */
export const parseLcov = (content, workspaceRoot = '') => {
  const files = new Map()
  let current
  for (const line of content.split('\n')) {
    if (line.startsWith('SF:')) {
      const source = line.slice(3).trim()
      current = resolve(workspaceRoot, source)
      if (!files.has(current)) files.set(current, new Map())
    } else if (line.startsWith('DA:') && current) {
      const [lineNumber, hits] = line.slice(3).split(',').map(Number)
      if (Number.isInteger(lineNumber) && Number.isFinite(hits)) files.get(current).set(lineNumber, (files.get(current).get(lineNumber) ?? 0) + hits)
    }
  }
  return files
}

/** Parse unified diff output into added line numbers per repository-relative file. */
export const parseUnifiedDiff = (diff) => {
  const changed = new Map()
  let file
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ b/')) {
      file = line.slice(6).trim()
      if (!changed.has(file)) changed.set(file, new Set())
      continue
    }
    if (line.startsWith('+++ /dev/null')) {
      file = undefined
      continue
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/u.exec(line)
    if (!hunk || !file) continue
    const start = Number(hunk[1])
    const count = hunk[2] === undefined ? 1 : Number(hunk[2])
    for (let number = start; number < start + count; number++) changed.get(file).add(number)
  }
  return changed
}

const git = (args, cwd = repoRoot) => execFileSync('git', args, { cwd, encoding: 'utf8' })

/** Collect added line ranges for working tree or committed changes relative to a base ref. */
export const changedLines = (baseRef, cwd = repoRoot) => {
  const changed = parseUnifiedDiff(git(['diff', '--unified=0', '--no-color', baseRef], cwd))
  const untracked = git(['ls-files', '--others', '--exclude-standard'], cwd).split('\n').filter(Boolean)
  for (const file of untracked) {
    const lines = readFileSync(join(cwd, file), 'utf8').split('\n').length
    const set = new Set()
    for (let number = 1; number <= lines; number++) set.add(number)
    changed.set(file, set)
  }
  return changed
}

const isProductionSource = (file) => productionRoots.some((prefix) => file.startsWith(prefix)) && /\.(?:ts|tsx)$/u.test(file) && !/\.test\.(?:ts|tsx)$/u.test(file) && !/\.d\.ts$/u.test(file)
const nonCoverable = (line) => !line.trim() || /^(?:\/\/|\/\*|\*|\*\/)/u.test(line.trim())

const loadTypescript = () => {
  try {
    return createRequire(join(repoRoot, 'apps/desktop/package.json'))('typescript')
  } catch {
    return undefined
  }
}

/** Lines covered entirely by TypeScript type-only declarations when a file was never loaded at runtime. */
const typeOnlyLines = (source, typescript) => {
  const typeLines = new Set()
  if (!typescript || !source.trim()) return typeLines
  const sf = typescript.createSourceFile('changed.ts', source, typescript.ScriptTarget.Latest, true)
  const lineOf = (position) => sf.getLineAndCharacterOfPosition(position).line + 1
  const runtimeLines = new Set()
  const markType = (node) => {
    const start = lineOf(node.getStart(sf))
    const end = lineOf(node.getEnd())
    for (let line = start; line <= end; line++) typeLines.add(line)
  }
  const markRuntime = (node) => {
    const start = lineOf(node.getStart(sf))
    const end = lineOf(node.getEnd())
    for (let line = start; line <= end; line++) runtimeLines.add(line)
  }
  const typeOnlyNode = (node) => {
    if (typescript.isInterfaceDeclaration(node) || typescript.isTypeAliasDeclaration(node)) return true
    if (typescript.canHaveModifiers(node) && typescript.getModifiers(node)?.some((modifier) => modifier.kind === typescript.SyntaxKind.DeclareKeyword)) return true
    if (typescript.isImportDeclaration(node)) {
      const clause = node.importClause
      const named = clause?.namedBindings && typescript.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : undefined
      return !!clause && (clause.isTypeOnly || (!!named && named.length > 0 && named.every((element) => element.isTypeOnly) && !clause.name))
    }
    if (typescript.isExportDeclaration(node)) {
      if (node.isTypeOnly) return true
      const elements = node.exportClause && typescript.isNamedExports(node.exportClause) ? node.exportClause.elements : undefined
      return !!elements && elements.length > 0 && elements.every((element) => element.isTypeOnly)
    }
    return false
  }
  const visit = (node) => {
    if (typeOnlyNode(node)) {
      markType(node)
      return
    }
    markRuntime(node)
    typescript.forEachChild(node, visit)
  }
  sf.statements.forEach(visit)
  return new Set([...typeLines].filter((line) => !runtimeLines.has(line)))
}

/** Compare changed coverable lines against hit data, using max hits across coverage reports. */
export const evaluateCoverage = ({ root, changed, lcovFiles, allowlist = [], threshold = defaultThreshold, readFile = readFileSync, typescript = loadTypescript() }) => {
  const coverage = new Map()
  for (const { workspaceRoot, content } of lcovFiles) {
    for (const [file, lines] of parseLcov(content, workspaceRoot)) {
      if (!coverage.has(file)) coverage.set(file, new Map())
      const merged = coverage.get(file)
      for (const [lineNumber, hits] of lines) merged.set(lineNumber, Math.max(merged.get(lineNumber) ?? 0, hits))
    }
  }
  if (!Array.isArray(allowlist)) throw new Error('Invalid coverage allowlist: expected an array')
  const allowed = new Set()
  const usedAllowlist = new Set()
  for (const [index, entry] of allowlist.entries()) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.file !== 'string' ||
      !entry.file.trim() ||
      typeof entry.reason !== 'string' ||
      !entry.reason.trim() ||
      typeof entry.cleanup !== 'string' ||
      !entry.cleanup.trim()
    )
      throw new Error(`Invalid coverage allowlist entry at index ${index} (file, reason and cleanup are required)`)
    if (!existsSync(resolve(root, entry.file))) throw new Error(`Stale coverage allowlist entry: ${entry.file}`)
    allowed.add(entry.file)
  }
  const rows = []
  let covered = 0
  let total = 0
  for (const [file, lineNumbers] of changed) {
    if (!isProductionSource(file) || bootstrapEntrypoints.has(file)) continue
    if (allowed.has(file)) {
      usedAllowlist.add(file)
      rows.push({ file, covered: 0, total: 0, exempt: true })
      continue
    }
    const absolute = resolve(root, file)
    const source = existsSync(absolute) ? readFile(absolute, 'utf8').split('\n') : []
    const hits = coverage.get(absolute) ?? new Map()
    const missing = !coverage.has(absolute)
    const ignoredTypeLines = missing && source.length > 0 ? typeOnlyLines(source.join('\n'), typescript) : new Set()
    let fileCovered = 0
    let fileTotal = 0
    for (const lineNumber of [...lineNumbers].sort((left, right) => left - right)) {
      const content = source[lineNumber - 1]
      if (source.length > 0 && (content === undefined || nonCoverable(content))) continue
      if (missing || source.length === 0) {
        if (ignoredTypeLines.has(lineNumber)) continue
        fileTotal++
        continue
      }
      const lineHits = hits.get(lineNumber)
      if (lineHits === undefined) continue
      fileTotal++
      if (lineHits > 0) fileCovered++
    }
    covered += fileCovered
    total += fileTotal
    if (fileTotal > 0) rows.push({ file, covered: fileCovered, total: fileTotal })
  }
  const unusedAllowlist = [...allowed].filter((file) => !usedAllowlist.has(file)).sort()
  const ratio = total === 0 ? 100 : (covered / total) * 100
  return { rows, covered, total, ratio, passed: ratio >= threshold, unusedAllowlist }
}

const main = () => {
  const args = process.argv.slice(2)
  const baseArg = args.find((arg) => arg.startsWith('--base='))
  const thresholdArg = args.find((arg) => arg.startsWith('--threshold='))
  const baseRef = baseArg?.slice('--base='.length) ?? process.env.BASE_REF ?? 'HEAD'
  const threshold = thresholdArg ? Number(thresholdArg.slice('--threshold='.length)) : defaultThreshold
  if (!Number.isFinite(threshold)) throw new Error('Coverage threshold must be a number')
  const hasBase = (() => {
    try {
      git(['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`])
      return true
    } catch {
      return false
    }
  })()
  if (!hasBase) {
    console.log(`Patch coverage skipped: base ref ${baseRef} is unavailable`)
    return
  }
  const allowlistPath = join(repoRoot, 'scripts/coverage-allowlist.json')
  const allowlist = existsSync(allowlistPath) ? JSON.parse(readFileSync(allowlistPath, 'utf8')) : []
  const lcovFiles = lcovSources.filter((path) => existsSync(join(repoRoot, path))).map((path) => {
    const workspaceRoot = path.startsWith('apps/renderer/')
      ? join(repoRoot, 'apps/renderer')
      : path.startsWith('apps/desktop/')
        ? join(repoRoot, 'apps/desktop')
        : join(repoRoot, 'packages/shared')
    return { workspaceRoot, content: readFileSync(join(repoRoot, path), 'utf8') }
  })
  const result = evaluateCoverage({ root: repoRoot, changed: changedLines(baseRef), lcovFiles, allowlist, threshold })
  for (const row of result.rows)
    console.log(row.exempt ? `- ${row.file} (allowlisted)` : `- ${row.file}: ${row.covered}/${row.total} changed lines (${row.total ? ((row.covered / row.total) * 100).toFixed(1) : '100.0'}%)`)
  for (const file of result.unusedAllowlist) console.warn(`Coverage allowlist entry unused in this patch (review cleanup): ${file}`)
  console.log(`Patch coverage: ${result.covered}/${result.total} changed lines (${result.ratio.toFixed(2)}%) against ${threshold}% floor`)
  if (!result.passed) {
    console.error(`Patch coverage failed: ${result.ratio.toFixed(2)}% is below ${threshold}%`)
    process.exitCode = 1
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main()
