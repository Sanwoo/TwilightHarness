import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PluginInspection, PluginReceipt, PluginRecord } from '@workspace/shared/capabilities'
import { pluginIssueItems, pluginReceiptRetryable, pluginRecordId, pluginRecordSummary, pluginUnresolvedErrorReceipts } from '../src/plugins/plugin-manager-model.ts'

const inspectionFor = (id: string, source: string): PluginInspection => ({
  id: `${id}@local`,
  marketplace: 'local',
  source,
  kind: 'local',
  packageName: `@acme/${id}`,
  compatible: true,
  reason: null,
  manifest: { id, name: id, version: '1.0.0', manifestVersion: 2, format: 'portable', skills: [] },
})

const receipt = (operationId: string, request: PluginReceipt['request'], overrides: Partial<PluginReceipt> = {}): PluginReceipt => ({
  operationId,
  request,
  phase: 'settled',
  startedAt: 1,
  finishedAt: 2,
  changed: false,
  application: 'applied',
  stage: 'install',
  error: null,
  ...overrides,
})

const failed = (operationId: string, request: PluginReceipt['request'], overrides: Partial<PluginReceipt> = {}): PluginReceipt =>
  receipt(operationId, request, { application: 'failed', error: { code: `${request.action}-failed`, message: '操作失败' }, ...overrides })

const unresolvedIds = (operations: readonly PluginReceipt[]): string[] => pluginUnresolvedErrorReceipts(operations).map((row) => row.operationId)

test('unresolved receipts clear after a later attempt or successful lifecycle operation for the same target', (): void => {
  assert.deepEqual(unresolvedIds([failed('update-failed', { action: 'update', pluginId: 'alpha' }), receipt('update-ok', { action: 'update', pluginId: 'alpha' })]), [])
  assert.deepEqual(unresolvedIds([failed('update-failed', { action: 'update', pluginId: 'alpha' }), receipt('remove-ok', { action: 'remove', pluginId: 'alpha' })]), [])
  assert.deepEqual(
    unresolvedIds([
      receipt('inspect-failed', { action: 'inspect', source: '/plugins/alpha' }, { stage: 'inspect', application: 'failed', error: { code: 'inspect-failed', message: '来源不可读' } }),
      receipt('inspect-ok', { action: 'inspect', source: '/plugins/alpha' }, { stage: 'inspect' }),
    ]),
    [],
  )
  assert.deepEqual(
    unresolvedIds([
      receipt('install-failed', { action: 'install', source: '/plugins/alpha' }, { application: 'failed', error: { code: 'install-failed', message: '来源不可读' } }),
      receipt('install-ok', { action: 'install', source: '/plugins/alpha' }, { inspection: inspectionFor('alpha', '/plugins/alpha') }),
    ]),
    [],
  )
  assert.deepEqual(
    unresolvedIds([
      receipt('inspect-failed', { action: 'inspect', source: '/plugins/alpha' }, { stage: 'inspect', application: 'failed', error: { code: 'inspect-failed', message: '来源不可读' } }),
      receipt('install-ok', { action: 'install', source: '/plugins/alpha' }, { inspection: inspectionFor('alpha', '/plugins/alpha') }),
    ]),
    [],
  )
})

test('unresolved receipts keep failures that lack a later successful lifecycle operation', (): void => {
  const failedInstall = receipt('install-failed', { action: 'install', source: '/plugins/alpha' }, { application: 'failed', error: { code: 'install-failed', message: '来源不可读' } })
  const inspectLater = receipt('inspect-ok', { action: 'inspect', source: '/plugins/alpha' }, { stage: 'inspect' })
  const failedInspect = receipt(
    'inspect-failed',
    { action: 'inspect', source: '/plugins/alpha' },
    { stage: 'inspect', application: 'failed', error: { code: 'inspect-failed', message: '来源不可读' } },
  )
  const otherInstall = receipt('install-other', { action: 'install', source: '/plugins/beta' }, { inspection: inspectionFor('beta', '/plugins/beta') })
  assert.deepEqual(unresolvedIds([failedInstall]), ['install-failed'])
  assert.deepEqual(unresolvedIds([failed('list-failed', { action: 'list' }, { stage: 'list' }), inspectLater]), ['list-failed'])
  assert.deepEqual(unresolvedIds([failedInstall, inspectLater]), ['install-failed'])
  assert.deepEqual(unresolvedIds([failedInspect, otherInstall]), ['inspect-failed'])

  const firstAttempt = receipt('install-first', { action: 'install', source: '/plugins/alpha' }, { application: 'failed', error: { code: 'install-failed', message: '第一次失败' } })
  const secondAttempt = receipt(
    'install-second',
    { action: 'install', source: '/plugins/alpha' },
    { inspection: inspectionFor('alpha', '/plugins/alpha'), application: 'failed', error: { code: 'install-failed', message: '第二次失败' } },
  )
  assert.deepEqual(unresolvedIds([firstAttempt, secondAttempt]), ['install-second'])
})

test('different known targets sharing a source never resolve each other', (): void => {
  const failedAlpha = failed('update-alpha-failed', { action: 'update', pluginId: 'alpha', source: '/shared' })
  const okBeta = receipt('update-beta-ok', { action: 'update', pluginId: 'beta', source: '/shared' })
  const failedBeta = failed('update-beta-failed', { action: 'update', pluginId: 'beta', source: '/shared' })
  assert.deepEqual(unresolvedIds([failedAlpha, okBeta]), ['update-alpha-failed'])
  assert.deepEqual(unresolvedIds([failedAlpha, failedBeta]), ['update-beta-failed', 'update-alpha-failed'])

  const failedInstallAlpha = receipt(
    'install-alpha-failed',
    { action: 'install', source: '/shared' },
    { inspection: inspectionFor('alpha', '/shared'), application: 'failed', error: { code: 'install-failed', message: '安装失败' } },
  )
  const okUpdateBeta = receipt('update-beta-ok', { action: 'update', pluginId: 'beta', source: '/shared' })
  assert.deepEqual(unresolvedIds([failedInstallAlpha, okUpdateBeta]), ['install-alpha-failed'])
})

test('in-progress or unconfirmed lifecycle operations do not resolve earlier failures', (): void => {
  const failedEnable = failed('enable-failed', { action: 'enable', pluginId: 'alpha' })
  const startedRemove = receipt('remove-started', { action: 'remove', pluginId: 'alpha' }, { phase: 'started', application: 'unchanged' })
  const unknownRemove = receipt('remove-unknown', { action: 'remove', pluginId: 'alpha' }, { phase: 'unknown', application: 'unknown' })
  const settledUnknownUpdate = receipt('update-unknown', { action: 'update', pluginId: 'alpha' }, { application: 'unknown' })
  assert.deepEqual(unresolvedIds([failedEnable, startedRemove]), ['enable-failed'])
  assert.deepEqual(unresolvedIds([failedEnable, unknownRemove]), ['enable-failed'])
  assert.deepEqual(unresolvedIds([failedEnable, settledUnknownUpdate]), ['enable-failed'])
})

test('unresolved errors keep newest-first order and include unknown-phase receipts without retrying them', (): void => {
  const unknown = receipt('unknown', { action: 'remove', pluginId: 'alpha' }, { stage: 'remove', phase: 'unknown', application: 'unknown', error: { code: 'reconcile-failed', message: '核对磁盘' } })
  const olderFailed = failed('update-failed', { action: 'update', pluginId: 'beta' })
  assert.deepEqual(unresolvedIds([olderFailed, unknown]), ['unknown', 'update-failed'])
  assert.equal(pluginReceiptRetryable(unknown), false)
  assert.equal(pluginReceiptRetryable(olderFailed), true)
})

test('issue projection includes every activation error alongside unresolved receipts', (): void => {
  const issues = pluginIssueItems({ alpha: '插件 alpha 客户端加载失败，请重试。', broken: '插件 broken 客户端加载失败，请重试。' }, [
    failed('update-failed', { action: 'update', pluginId: 'alpha' }),
    receipt('update-ok', { action: 'update', pluginId: 'alpha' }),
    failed('install-failed', { action: 'install', source: 'bad-package' }),
  ])
  assert.deepEqual(
    issues.map((issue) => `${issue.kind}:${issue.title}`),
    ['activation:alpha', 'activation:broken', 'receipt:bad-package'],
  )
  assert.equal(issues[2]?.description, 'install-failed: 操作失败')
})

test('portable plugin records expose identity and Agent Plugins component summary', (): void => {
  const portable: PluginRecord = {
    id: 'review-tools@local',
    marketplace: 'local',
    packageName: 'review-tools',
    source: 'file:/plugins/review-tools',
    enabled: true,
    compatible: true,
    reason: null,
    contentDigest: 'a'.repeat(64),
    manifest: {
      manifestVersion: 2,
      id: 'review-tools',
      name: 'review-tools',
      version: '1.2.0',
      format: 'portable',
      skills: ['review'],
      mcpServers: [{ serverName: 'notes', transport: 'streamable-http', url: 'https://example.com/mcp' }],
      compatibility: [
        { component: 'hooks', status: 'unsupported', message: '当前版本不执行插件 hooks；已解析并将跳过。' },
        { component: 'apps', status: 'ignored', message: '忽略' },
      ],
    },
  }
  assert.equal(pluginRecordId(portable), 'review-tools@local')
  assert.equal(pluginRecordSummary(portable), '1 个技能 · 1 个 MCP server · 1 个不支持项')
})
