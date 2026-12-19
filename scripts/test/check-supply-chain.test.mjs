import assert from 'node:assert/strict'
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
    writeFileSync(join(dist, 'assets/icon.png'), 'ignored')
    writeFileSync(
      join(dist, '.vite/manifest.json'),
      JSON.stringify({
        'index.html': { file: 'assets/index-abc.js', isEntry: true },
        'src/markdown.ts': { file: 'assets/markdown-vendor-abc.js' },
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
