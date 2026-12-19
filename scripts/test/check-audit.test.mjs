import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evaluateAudit, validateAuditAllowlist } from '../check-audit.mjs'

const advisory = (patch) => ({
  id: 1,
  github_advisory_id: 'GHSA-aaaa-bbbb-cccc',
  npm_advisory_id: null,
  module_name: 'pkg',
  severity: 'high',
  title: 'Advisory title',
  patched_versions: '>=2.0.0',
  ...patch,
})

const today = new Date('2026-01-15T00:00:00.000Z')

test('audit gate ignores low/moderate advisories and passes an empty report', () => {
  const low = evaluateAudit({ advisories: { 1: advisory({ severity: 'low' }) } }, [], today)
  assert.equal(low.blockingCount, 0)
  assert.deepEqual(low.violations, [])
  const empty = evaluateAudit({ advisories: {} }, [], today)
  assert.equal(empty.advisoryCount, 0)
  assert.deepEqual(empty.violations, [])
})

test('audit gate blocks unmatched high/critical advisories but accepts active reviewed exceptions', () => {
  const report = { advisories: { 1: advisory({ severity: 'critical' }), 2: advisory({ github_advisory_id: 'GHSA-dddd-eeee-ffff', module_name: 'other' }) } }
  const blocked = evaluateAudit(report, [], today)
  assert.equal(blocked.blockingCount, 2)
  assert.equal(blocked.violations.length, 2)
  const entry = { advisory: 'GHSA-aaaa-bbbb-cccc', package: 'pkg', reason: 'temporary transitive exposure', reviewBy: '2026-02-01' }
  const allowed = evaluateAudit(report, [entry], today)
  assert.equal(allowed.violations.length, 1)
  assert.equal(allowed.violations[0].package, 'other')
  assert.equal(allowed.usedAllowlist.length, 1)
})

test('audit gate matches numeric advisory IDs and does not suppress a different package with the same ID', () => {
  const report = { advisories: { 777: advisory({ id: 777, github_advisory_id: 'GHSA-1111-2222-3333', module_name: 'pkg' }) } }
  const numeric = evaluateAudit(report, [{ advisory: '777', package: 'pkg', reason: 'reviewed', reviewBy: '2026-01-15' }], today)
  assert.equal(numeric.violations.length, 0)
  const otherPackage = evaluateAudit(report, [{ advisory: '777', package: 'other', reason: 'reviewed', reviewBy: '2026-01-15' }], today)
  assert.equal(otherPackage.violations.length, 1)
  assert.equal(otherPackage.unusedAllowlist.length, 1)
})

test('audit gate treats expired exceptions as violations even when no advisory currently matches', () => {
  const report = { advisories: { 1: advisory({}) } }
  const expiredEntry = { advisory: 'GHSA-aaaa-bbbb-cccc', package: 'pkg', reason: 'pending fix', reviewBy: '2026-01-14' }
  const result = evaluateAudit(report, [expiredEntry], today)
  assert.equal(result.violations.length, 1)
  assert.match(result.violations[0].reason, /expired/)
  assert.equal(result.expired.length, 1)
  const unusedExpired = evaluateAudit({ advisories: {} }, [expiredEntry], today)
  assert.equal(unusedExpired.violations.length, 0)
  assert.equal(unusedExpired.expired.length, 1)
  assert.equal(unusedExpired.unusedAllowlist.length, 0)
})

test('audit policy validation rejects malformed entries and invalid reports', () => {
  assert.throws(() => validateAuditAllowlist({}), /must be an array/)
  assert.throws(() => validateAuditAllowlist([{ advisory: 'GHSA-aaaa-bbbb-cccc', package: 'pkg', reason: 'x' }]), /Invalid audit allowlist entry/)
  assert.throws(() => validateAuditAllowlist([{ advisory: 'GHSA-aaaa-bbbb-cccc', package: ' ', reason: 'x', reviewBy: '2026-02-01' }]), /Invalid audit allowlist entry/)
  assert.throws(() => validateAuditAllowlist([{ advisory: 'GHSA-aaaa-bbbb-cccc', package: 'pkg', reason: '', reviewBy: '2026-02-01' }]), /Invalid audit allowlist entry/)
  assert.throws(() => validateAuditAllowlist([{ advisory: 'not-an-advisory', package: 'pkg', reason: 'x', reviewBy: '2026-02-01' }]), /Invalid audit allowlist entry/)
  assert.throws(() => validateAuditAllowlist([{ advisory: 'GHSA-aaaa-bbbb-cccc', package: 'pkg', reason: 'x', reviewBy: '2026-02-30' }]), /Invalid audit allowlist entry/)
  assert.throws(() => validateAuditAllowlist([{ advisory: 'GHSA-aaaa-bbbb-cccc', package: 'pkg', reason: 'x', reviewBy: '2026/02/01' }]), /Invalid audit allowlist entry/)
  assert.deepEqual(validateAuditAllowlist([{ advisory: 'GHSA-aaaa-bbbb-cccc', package: ' pkg ', reason: 'ok', reviewBy: '2026-02-01' }]), [
    { advisory: 'GHSA-aaaa-bbbb-cccc', package: 'pkg', reason: 'ok', reviewBy: '2026-02-01' },
  ])
  assert.throws(() => evaluateAudit(null, [], today), /Audit report is invalid/)
  assert.throws(() => evaluateAudit({ advisories: [] }, [], today), /Audit report is invalid/)
})
