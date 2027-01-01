import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { evaluateBundle, measureBundle } from '../check-bundle-budget.mjs'
import { evaluateLicenses, licenseAllowed, validateLicensePolicy } from '../check-licenses.mjs'

test('bundle measurement reads unique manifest assets and evaluates configured limits', () => {
  const dist = mkdtempSync(join(tmpdir(), 'bundle-budget-'))
  try {
    mkdirSync(join(dist, '.vite'), { recursive: true })
    mkdirSync(join(dist, 'assets'), { recursive: true })
    writeFileSync(join(dist, 'assets/index-abc.js'), 'fedcba9876543210'.repeat(10000))
    writeFileSync(join(dist, 'assets/markdown-vendor-abc.js'), '0123456789abcdef'.repeat(5000))
    writeFileSync(join(dist, 'assets/shiki-runtime-abc.js'), 'abcdef0123456789'.repeat(4000))
    writeFileSync(join(dist, 'assets/icon.png'), 'ignored')
    writeFileSync(
      join(dist, '.vite/manifest.json'),
      JSON.stringify({
        'index.html': { file: 'assets/index-abc.js', isEntry: true, dynamicImports: ['src/workbench/markdown/shiki-runtime.ts'] },
        'src/markdown.ts': { file: 'assets/markdown-vendor-abc.js' },
        'src/workbench/markdown/shiki-runtime.ts': { file: 'assets/shiki-runtime-abc.js', isDynamicEntry: true },
        'icon': { file: 'assets/icon.png' },
      }),
    )
    const report = measureBundle(dist)
    assert.equal(report.files, 2)
    assert.ok(report.totalGzipKb > 0)
    assert.equal(report.largestChunk.file, 'assets/index-abc.js')
    assert.ok(report.markdownVendorGzipKb > 0)
    assert.equal(evaluateBundle(report, { limits: { totalGzipKb: 0.01, largestChunkGzipKb: 999, markdownVendorGzipKb: 999 } }).passed, false)
    assert.equal(evaluateBundle(report, { limits: { totalGzipKb: 999, largestChunkGzipKb: 999, markdownVendorGzipKb: 999 } }).passed, true)
  } finally {
    rmSync(dist, { recursive: true, force: true })
  }
})

test('bundle measurement separates only Shiki-only chunks while keeping shared and non-Shiki dynamic outputs in the app budget', () => {
  const dist = mkdtempSync(join(tmpdir(), 'bundle-shiki-'))
  try {
    mkdirSync(join(dist, '.vite'), { recursive: true })
    mkdirSync(join(dist, 'assets'), { recursive: true })
    writeFileSync(join(dist, 'assets/index-abc.js'), randomBytes(4000).toString('hex'))
    writeFileSync(join(dist, 'assets/shared-abc.js'), randomBytes(1000).toString('hex'))
    writeFileSync(join(dist, 'assets/other-dynamic-abc.js'), randomBytes(3000).toString('hex'))
    writeFileSync(join(dist, 'assets/shiki-runtime-abc.js'), randomBytes(4000).toString('hex'))
    writeFileSync(join(dist, 'assets/lang-abc.js'), randomBytes(8000).toString('hex'))
    writeFileSync(
      join(dist, '.vite/manifest.json'),
      JSON.stringify({
        'index.html': { file: 'assets/index-abc.js', isEntry: true, imports: ['_shared-abc.js'], dynamicImports: ['src/workbench/markdown/shiki-runtime.ts'] },
        '_shared-abc.js': { file: 'assets/shared-abc.js' },
        'src/workbench/markdown/shiki-runtime.ts': {
          file: 'assets/shiki-runtime-abc.js',
          isDynamicEntry: true,
          imports: ['_shared-abc.js'],
          dynamicImports: ['../../node_modules/shiki/dist/langs/lang.mjs', 'src/workbench/other-dynamic.ts'],
        },
        '../../node_modules/shiki/dist/langs/lang.mjs': { file: 'assets/lang-abc.js', isDynamicEntry: true },
        'src/workbench/other-dynamic.ts': { file: 'assets/other-dynamic-abc.js', isDynamicEntry: true },
      }),
    )
    const report = measureBundle(dist)
    assert.equal(report.files, 3)
    assert.deepEqual(report.shikiOnDemand.files, 2)
    assert.ok(report.shikiOnDemand.gzipKb > 0)
    assert.deepEqual(
      report.topChunks.map((chunk) => chunk.file),
      ['assets/index-abc.js', 'assets/other-dynamic-abc.js', 'assets/shared-abc.js'],
    )
  } finally {
    rmSync(dist, { recursive: true, force: true })
  }
})

test('bundle measurement rejects a Shiki runtime that is statically reachable from an app entry', () => {
  const dist = mkdtempSync(join(tmpdir(), 'bundle-shiki-static-'))
  try {
    mkdirSync(join(dist, '.vite'), { recursive: true })
    mkdirSync(join(dist, 'assets'), { recursive: true })
    writeFileSync(join(dist, 'assets/index-abc.js'), randomBytes(100).toString('hex'))
    writeFileSync(join(dist, 'assets/shared-abc.js'), randomBytes(100).toString('hex'))
    writeFileSync(join(dist, 'assets/shiki-runtime-abc.js'), randomBytes(100).toString('hex'))
    const manifest = {
      'index.html': { file: 'assets/index-abc.js', isEntry: true, imports: ['_shared-abc.js'] },
      '_shared-abc.js': { file: 'assets/shared-abc.js', imports: ['src/workbench/markdown/shiki-runtime.ts'] },
      'src/workbench/markdown/shiki-runtime.ts': { file: 'assets/shiki-runtime-abc.js', isDynamicEntry: true },
    }
    writeFileSync(join(dist, '.vite/manifest.json'), JSON.stringify(manifest))
    assert.throws(() => measureBundle(dist), /statically reachable from an app entry/u)
    manifest['src/workbench/markdown/shiki-runtime.ts'].isDynamicEntry = false
    manifest['index.html'].imports = []
    manifest['index.html'].dynamicImports = ['src/workbench/markdown/shiki-runtime.ts']
    writeFileSync(join(dist, '.vite/manifest.json'), JSON.stringify(manifest))
    assert.throws(() => measureBundle(dist), /must remain a dynamic entry/u)
  } finally {
    rmSync(dist, { recursive: true, force: true })
  }
})

test('bundle measurement rejects non-entry app dynamic chunks that statically import the Shiki runtime', () => {
  const dist = mkdtempSync(join(tmpdir(), 'bundle-shiki-dynamic-app-'))
  try {
    mkdirSync(join(dist, '.vite'), { recursive: true })
    mkdirSync(join(dist, 'assets'), { recursive: true })
    writeFileSync(join(dist, 'assets/index-abc.js'), randomBytes(100).toString('hex'))
    writeFileSync(join(dist, 'assets/settings-page-abc.js'), randomBytes(100).toString('hex'))
    writeFileSync(join(dist, 'assets/shiki-runtime-abc.js'), randomBytes(100).toString('hex'))
    writeFileSync(
      join(dist, '.vite/manifest.json'),
      JSON.stringify({
        'index.html': { file: 'assets/index-abc.js', isEntry: true, dynamicImports: ['src/settings/settings-page.tsx'] },
        'src/settings/settings-page.tsx': {
          file: 'assets/settings-page-abc.js',
          isDynamicEntry: true,
          imports: ['src/workbench/markdown/shiki-runtime.ts'],
        },
        'src/workbench/markdown/shiki-runtime.ts': { file: 'assets/shiki-runtime-abc.js', isDynamicEntry: true },
      }),
    )
    assert.throws(() => measureBundle(dist), /statically reachable from an app entry/u)
  } finally {
    rmSync(dist, { recursive: true, force: true })
  }
})

test('bundle measurement requires the Shiki runtime manifest entry to exist', () => {
  const dist = mkdtempSync(join(tmpdir(), 'bundle-shiki-missing-'))
  try {
    mkdirSync(join(dist, '.vite'), { recursive: true })
    mkdirSync(join(dist, 'assets'), { recursive: true })
    writeFileSync(join(dist, 'assets/index-abc.js'), randomBytes(100).toString('hex'))
    writeFileSync(join(dist, 'assets/shiki-runtime-renamed.js'), randomBytes(100).toString('hex'))
    writeFileSync(
      join(dist, '.vite/manifest.json'),
      JSON.stringify({
        'index.html': { file: 'assets/index-abc.js', isEntry: true },
        'src/workbench/markdown/shiki-runtime-next.ts': { file: 'assets/shiki-runtime-renamed.js', isDynamicEntry: true },
      }),
    )
    assert.throws(() => measureBundle(dist), /shiki-runtime\.ts manifest entry/u)
  } finally {
    rmSync(dist, { recursive: true, force: true })
  }
})

test('bundle measurement only exempts real node_modules Shiki package chunks', () => {
  const dist = mkdtempSync(join(tmpdir(), 'bundle-shiki-package-'))
  try {
    mkdirSync(join(dist, '.vite'), { recursive: true })
    mkdirSync(join(dist, 'assets'), { recursive: true })
    writeFileSync(join(dist, 'assets/index-abc.js'), randomBytes(9000).toString('hex'))
    writeFileSync(join(dist, 'assets/app-shiki-helper.js'), randomBytes(8000).toString('hex'))
    writeFileSync(join(dist, 'assets/scoped-shiki-helper.js'), randomBytes(7000).toString('hex'))
    writeFileSync(join(dist, 'assets/shiki-runtime-abc.js'), randomBytes(6000).toString('hex'))
    writeFileSync(join(dist, 'assets/lang-abc.js'), randomBytes(10000).toString('hex'))
    writeFileSync(
      join(dist, '.vite/manifest.json'),
      JSON.stringify({
        'index.html': { file: 'assets/index-abc.js', isEntry: true, dynamicImports: ['src/workbench/markdown/shiki-runtime.ts'] },
        'src/workbench/markdown/shiki-runtime.ts': {
          file: 'assets/shiki-runtime-abc.js',
          isDynamicEntry: true,
          dynamicImports: [
            '../../node_modules/.pnpm/shiki@4.6.0/node_modules/shiki/dist/langs/c.mjs',
            'src/app/shiki/helper.ts',
            'src/@scope/shiki/helper.ts',
          ],
        },
        '../../node_modules/.pnpm/shiki@4.6.0/node_modules/shiki/dist/langs/c.mjs': { file: 'assets/lang-abc.js', isDynamicEntry: true },
        'src/app/shiki/helper.ts': { file: 'assets/app-shiki-helper.js' },
        'src/@scope/shiki/helper.ts': { file: 'assets/scoped-shiki-helper.js' },
      }),
    )
    const report = measureBundle(dist)
    assert.equal(report.shikiOnDemand.files, 2)
    assert.equal(report.files, 3)
    assert.deepEqual(
      report.topChunks.map((chunk) => chunk.file).sort(),
      ['assets/app-shiki-helper.js', 'assets/index-abc.js', 'assets/scoped-shiki-helper.js'],
    )
  } finally {
    rmSync(dist, { recursive: true, force: true })
  }
})

test('bundle measurement rejects missing manifest references, imports, dynamic imports and asset files', () => {
  const dist = mkdtempSync(join(tmpdir(), 'bundle-missing-'))
  try {
    mkdirSync(join(dist, '.vite'), { recursive: true })
    mkdirSync(join(dist, 'assets'), { recursive: true })
    writeFileSync(join(dist, 'assets/shiki-runtime-abc.js'), randomBytes(100).toString('hex'))
    const manifest = {
      'index.html': { file: 'assets/index-abc.js', isEntry: true, imports: ['_missing-import.js'] },
      'src/workbench/markdown/shiki-runtime.ts': { file: 'assets/shiki-runtime-abc.js', isDynamicEntry: true },
    }
    const writeManifest = () => writeFileSync(join(dist, '.vite/manifest.json'), JSON.stringify(manifest))
    writeManifest()
    assert.throws(() => measureBundle(dist), /references missing entry: _missing-import\.js/u)
    manifest['index.html'] = { file: 'assets/index-abc.js', isEntry: true, dynamicImports: ['src/missing-dynamic.ts'] }
    writeManifest()
    assert.throws(() => measureBundle(dist), /references missing entry: src\/missing-dynamic\.ts/u)
    manifest['index.html'] = { file: 'assets/index-abc.js', isEntry: true, dynamicImports: ['src/workbench/markdown/shiki-runtime.ts'], css: ['assets/missing.css'] }
    writeManifest()
    assert.throws(() => measureBundle(dist), /references missing asset file: assets\/index-abc\.js/u)
    writeFileSync(join(dist, 'assets/index-abc.js'), randomBytes(100).toString('hex'))
    assert.throws(() => measureBundle(dist), /references missing asset file: assets\/missing\.css/u)
  } finally {
    rmSync(dist, { recursive: true, force: true })
  }
})

test('bundle evaluation enforces the independent Shiki on-demand limit without relaxing app budgets', () => {
  const report = { totalGzipKb: 100, largestChunkGzipKb: 50, markdownVendorGzipKb: 20, shikiOnDemand: { files: 2, gzipKb: 12 } }
  const limits = { totalGzipKb: 1010, largestChunkGzipKb: 140, markdownVendorGzipKb: 50, shikiOnDemandGzipKb: 10 }
  const result = evaluateBundle(report, { limits })
  assert.equal(result.passed, false)
  assert.deepEqual(result.violations, ['Shiki on-demand gzip 12 KiB exceeds budget 10 KiB'])
  assert.equal(evaluateBundle(report, { limits: { ...limits, shikiOnDemandGzipKb: 12 } }).passed, true)
})

test('license gate allows permissive expressions only when every branch includes an allowed option', () => {
  const allowed = ['MIT', 'ISC', 'Apache-2.0']
  assert.equal(licenseAllowed('MIT', allowed), true)
  assert.equal(licenseAllowed('(MIT OR CC0-1.0)', allowed), true)
  assert.equal(licenseAllowed('Apache-2.0 AND MIT', allowed), true)
  assert.equal(licenseAllowed('MIT AND GPL-3.0-only', allowed), false)
  assert.equal(licenseAllowed('GPL-3.0-only', allowed), false)
})

test('license gate respects SPDX parentheses and AND precedence over OR', () => {
  assert.equal(licenseAllowed('(MIT OR GPL-3.0-only) AND Apache-2.0', ['MIT']), false)
  assert.equal(licenseAllowed('(MIT OR GPL-3.0-only) AND Apache-2.0', ['MIT', 'Apache-2.0']), true)
  assert.equal(licenseAllowed('MIT AND (Apache-2.0 OR GPL-3.0-only)', ['MIT']), false)
  assert.equal(licenseAllowed('MIT AND (Apache-2.0 OR GPL-3.0-only)', ['MIT', 'Apache-2.0']), true)
  assert.equal(licenseAllowed('((MIT OR ISC))', ['ISC']), true)
  assert.equal(licenseAllowed('MIT WITH LLVM-exception', ['MIT']), false)
  assert.equal(licenseAllowed('MIT WITH LLVM-exception', ['MIT WITH LLVM-exception']), true)
  assert.equal(licenseAllowed('', ['MIT']), false)
  assert.equal(licenseAllowed('MIT OR (ISC', ['MIT']), false)
  assert.equal(licenseAllowed('MIT AND', ['MIT']), false)
})

test('license gate requires reviewed exceptions for unreviewed copyleft packages', () => {
  const policy = {
    allowed: ['MIT'],
    reviewedExceptions: [{ license: 'LGPL-3.0-or-later', packagePattern: '^@img/sharp-libvips-', reason: 'native runtime exception', cleanup: 'remove when sharp changes' }],
  }
  const groups = {
    MIT: [{ name: 'react', versions: ['1.0.0'] }],
    'LGPL-3.0-or-later': [
      { name: '@img/sharp-libvips-darwin-arm64', versions: ['1.0.0'] },
      { name: 'other-lgpl', versions: ['1.0.0'] },
    ],
  }
  const result = evaluateLicenses(groups, policy)
  assert.equal(result.violations.length, 1)
  assert.equal(result.violations[0].name, 'other-lgpl')
  assert.ok([...result.usedExceptions].includes('LGPL-3.0-or-later::^@img/sharp-libvips-'))
})

test('license policy validation rejects malformed allowlists and exception metadata', () => {
  assert.throws(() => validateLicensePolicy(null), /Invalid license policy/)
  assert.throws(() => validateLicensePolicy({ allowed: [] }), /allowed must be a non-empty array/)
  assert.throws(() => validateLicensePolicy({ allowed: ['MIT', ' '] }), /allowed must be a non-empty array/)
  assert.throws(() => validateLicensePolicy({ allowed: ['MIT'], reviewedExceptions: {} }), /reviewedExceptions must be an array/)
  const base = { license: 'LGPL-3.0-or-later', packagePattern: '^@img/sharp-libvips-', reason: 'native runtime exception', cleanup: 'remove when sharp changes' }
  assert.throws(() => validateLicensePolicy({ allowed: ['MIT'], reviewedExceptions: [{ ...base, reason: ' ' }] }), /Invalid license policy exception/)
  assert.throws(() => validateLicensePolicy({ allowed: ['MIT'], reviewedExceptions: [{ ...base, cleanup: '' }] }), /Invalid license policy exception/)
  assert.throws(() => validateLicensePolicy({ allowed: ['MIT'], reviewedExceptions: [{ ...base, packagePattern: '[' }] }), /invalid packagePattern regex/)
  assert.doesNotThrow(() => validateLicensePolicy({ allowed: ['MIT'], reviewedExceptions: [base] }))
  assert.doesNotThrow(() => validateLicensePolicy({ allowed: ['MIT'] }))
})
