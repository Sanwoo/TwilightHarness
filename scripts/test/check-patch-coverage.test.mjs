import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { evaluateCoverage, parseLcov, parseUnifiedDiff } from '../check-patch-coverage.mjs'

test('parseLcov merges relative SF paths into line hit maps', () => {
  const lcov = 'TN:\nSF:src/a.ts\nDA:1,2\nDA:2,0\nend_of_record\nSF:src/b.ts\nDA:5,1\n'
  const files = parseLcov(lcov, '/repo/apps/desktop')
  assert.equal(files.get('/repo/apps/desktop/src/a.ts').get(1), 2)
  assert.equal(files.get('/repo/apps/desktop/src/a.ts').get(2), 0)
  assert.equal(files.get('/repo/apps/desktop/src/b.ts').get(5), 1)
})

test('parseUnifiedDiff collects added line numbers and ignores deleted files', () => {
  const diff = [
    'diff --git a/apps/desktop/src/a.ts b/apps/desktop/src/a.ts',
    '--- a/apps/desktop/src/a.ts',
    '+++ b/apps/desktop/src/a.ts',
    '@@ -1,2 +1,3 @@',
    '@@ -9,0 +10,2 @@',
    'diff --git a/apps/desktop/src/gone.ts b/apps/desktop/src/gone.ts',
    '--- a/apps/desktop/src/gone.ts',
    '+++ /dev/null',
    '@@ -1,2 +0,0 @@',
  ].join('\n')
  const changed = parseUnifiedDiff(diff)
  assert.deepEqual([...changed.get('apps/desktop/src/a.ts')].sort((a, b) => a - b), [1, 2, 3, 10, 11])
  assert.equal(changed.has('apps/desktop/src/gone.ts'), false)
})

test('evaluateCoverage requires every changed executable line to be hit and marks missing files as uncovered', () => {
  const root = mkdtempSync(join(tmpdir(), 'patch-coverage-'))
  try {
    mkdirSync(join(root, 'apps/desktop/src'), { recursive: true })
    writeFileSync(join(root, 'apps/desktop/src/a.ts'), 'const a = 1\n// comment\n\nexport const b = 2\n')
    const lcovFiles = [{ workspaceRoot: join(root, 'apps/desktop'), content: 'SF:src/a.ts\nDA:1,1\nDA:4,0\n' }]
    const changed = new Map([['apps/desktop/src/a.ts', new Set([1, 2, 3, 4])]])
    const failed = evaluateCoverage({ root, changed, lcovFiles, threshold: 90 })
    assert.equal(failed.total, 2)
    assert.equal(failed.covered, 1)
    assert.equal(failed.passed, false)
    const missing = evaluateCoverage({ root, changed: new Map([['apps/desktop/src/new.ts', new Set([1])]]), lcovFiles: [], threshold: 90 })
    assert.equal(missing.passed, false)
    const allowed = evaluateCoverage({ root, changed, lcovFiles, allowlist: [{ file: 'apps/desktop/src/a.ts', reason: 'test', cleanup: 'never' }], threshold: 90 })
    assert.equal(allowed.passed, true)
    assert.equal(allowed.rows[0].exempt, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('evaluateCoverage rejects stale allowlist entries for missing files', () => {
  const root = mkdtempSync(join(tmpdir(), 'patch-coverage-'))
  try {
    assert.throws(
      () => evaluateCoverage({ root, changed: new Map(), lcovFiles: [], allowlist: [{ file: 'apps/desktop/src/gone.ts', reason: 'test', cleanup: 'never' }] }),
      /Stale coverage allowlist entry/,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('evaluateCoverage ignores packages/ui source changes until UI coverage exists', () => {
  const root = mkdtempSync(join(tmpdir(), 'patch-coverage-'))
  try {
    mkdirSync(join(root, 'packages/ui/src'), { recursive: true })
    writeFileSync(join(root, 'packages/ui/src/button.tsx'), 'export const Button = (): null => null\n')
    const result = evaluateCoverage({ root, changed: new Map([['packages/ui/src/button.tsx', new Set([1])]]), lcovFiles: [], threshold: 90 })
    assert.equal(result.passed, true)
    assert.equal(result.rows.length, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('evaluateCoverage validates allowlist metadata and reports entries unused by the current patch', () => {
  const root = mkdtempSync(join(tmpdir(), 'patch-coverage-'))
  try {
    mkdirSync(join(root, 'apps/desktop/src'), { recursive: true })
    writeFileSync(join(root, 'apps/desktop/src/a.ts'), 'export const a = 1\n')
    assert.throws(
      () => evaluateCoverage({ root, changed: new Map(), lcovFiles: [], allowlist: [{ file: 'apps/desktop/src/a.ts', reason: 'needed', cleanup: ' ' }] }),
      /Invalid coverage allowlist entry/,
    )
    assert.throws(
      () => evaluateCoverage({ root, changed: new Map(), lcovFiles: [], allowlist: [{ file: '', reason: 'needed', cleanup: 'remove later' }] }),
      /Invalid coverage allowlist entry/,
    )
    assert.throws(() => evaluateCoverage({ root, changed: new Map(), lcovFiles: [], allowlist: [null] }), /Invalid coverage allowlist entry/)
    assert.throws(() => evaluateCoverage({ root, changed: new Map(), lcovFiles: [], allowlist: { file: 'apps/desktop/src/a.ts' } }), /expected an array/)
    const result = evaluateCoverage({ root, changed: new Map(), lcovFiles: [], allowlist: [{ file: 'apps/desktop/src/a.ts', reason: 'needed', cleanup: 'remove later' }] })
    assert.deepEqual(result.unusedAllowlist, ['apps/desktop/src/a.ts'])
    assert.equal(result.passed, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('evaluateCoverage ignores declaration-only files while still counting runtime lines', () => {
  const root = mkdtempSync(join(tmpdir(), 'patch-coverage-'))
  try {
    mkdirSync(join(root, 'packages/shared/src'), { recursive: true })
    writeFileSync(
      join(root, 'packages/shared/src/types.ts'),
      `import type { Runtime } from './runtime.js'\nexport interface Shape {\n  id: string\n}\nexport type Alias = {\n  value: number\n}\ndeclare const env: string\nexport declare function declared(): void\nexport { type Shape as ShapeAlias }\n`,
    )
    const declarations = evaluateCoverage({
      root,
      changed: new Map([['packages/shared/src/types.ts', new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])]]),
      lcovFiles: [],
      threshold: 90,
    })
    assert.equal(declarations.total, 0)
    assert.equal(declarations.passed, true)
    writeFileSync(join(root, 'packages/shared/src/runtime.ts'), 'export type Alias = string\n\nexport const value = 1\n')
    const runtime = evaluateCoverage({
      root,
      changed: new Map([['packages/shared/src/runtime.ts', new Set([1, 3])]]),
      lcovFiles: [],
      threshold: 90,
    })
    assert.equal(runtime.total, 1)
    assert.equal(runtime.covered, 0)
    assert.equal(runtime.passed, false)
    writeFileSync(join(root, 'packages/shared/src/shared-line.ts'), 'export type Alias = string; export const value = 1\n')
    const sharedLine = evaluateCoverage({
      root,
      changed: new Map([['packages/shared/src/shared-line.ts', new Set([1])]]),
      lcovFiles: [],
      threshold: 90,
    })
    assert.equal(sharedLine.total, 1)
    assert.equal(sharedLine.passed, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('patch coverage CLI fails a repository whose changed production lines are uncovered', () => {
  const root = mkdtempSync(join(tmpdir(), 'patch-coverage-cli-'))
  try {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { cwd: root, encoding: 'utf8' })
    git('init', '-q')
    mkdirSync(join(root, 'apps/desktop/src'), { recursive: true })
    mkdirSync(join(root, 'scripts'), { recursive: true })
    writeFileSync(join(root, 'apps/desktop/src/a.ts'), 'export const a = 1\n')
    writeFileSync(join(root, 'scripts/check-patch-coverage.mjs'), readFileSync(new URL('../check-patch-coverage.mjs', import.meta.url)))
    git('add', '.')
    git('commit', '-q', '-m', 'base')
    writeFileSync(join(root, 'apps/desktop/src/a.ts'), 'export const a = 1\nexport const b = 2\n')
    mkdirSync(join(root, 'apps/desktop/coverage'), { recursive: true })
    writeFileSync(join(root, 'apps/desktop/coverage/lcov.info'), 'SF:src/a.ts\nDA:1,1\nDA:2,0\n')
    const result = (() => {
      try {
        return { status: 0, stdout: execFileSync(process.execPath, [join(root, 'scripts/check-patch-coverage.mjs'), '--base=HEAD'], { cwd: root, encoding: 'utf8' }) }
      } catch (error) {
        return { status: error.status, stdout: error.stdout }
      }
    })()
    assert.equal(result.status, 1, result.stdout)
    assert.match(result.stdout, /Patch coverage: 0\/1 changed lines \(0\.00%\)/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
