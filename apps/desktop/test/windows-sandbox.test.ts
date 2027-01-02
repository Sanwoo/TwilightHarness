import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ToolExecutionError } from '../src/execution/tools/tool-registry.ts'
import { getWindowsSandboxSetupStatus, installWindowsSandbox, uninstallWindowsSandbox } from '../src/platform/sandbox/sandbox.ts'
import { classifyWindowsSandboxStatus, type WindowsSandboxProbeStatus } from '../src/platform/sandbox/sandbox-windows.ts'

const readyProbe = (overrides: Partial<WindowsSandboxProbeStatus> = {}): WindowsSandboxProbeStatus => ({
  provisioned: true,
  credPresent: true,
  wfpState: 'installed',
  ...overrides,
})

test('Windows sandbox-runtime status probe reports provisioning without installing', { skip: process.platform !== 'win32' }, async (): Promise<void> => {
  const { checkWindowsSandboxStatusAsync, resolveSrtWin, VENDORED_SRT_WIN_EXE } = await import('@anthropic-ai/sandbox-runtime')
  const status = await checkWindowsSandboxStatusAsync({ srtWin: resolveSrtWin({ path: VENDORED_SRT_WIN_EXE }) })
  assert.equal(typeof status.user.provisioned, 'boolean')
  assert.equal(typeof status.user.credPresent, 'boolean')
  assert.equal(typeof status.wfp.state, 'string')
})

test('Windows sandbox status helper reports not required and rejects setup calls on non-Windows', { skip: process.platform === 'win32' }, async (): Promise<void> => {
  assert.deepEqual(await getWindowsSandboxSetupStatus(), {
    required: false,
    installed: true,
    versionMatches: true,
    message: '当前平台不需要 Windows 沙箱安装',
    operationResult: 'success',
  })
  for (const operation of [installWindowsSandbox, uninstallWindowsSandbox]) {
    await assert.rejects(operation(), (error: unknown) => error instanceof ToolExecutionError && error.code === 'SANDBOX_UNAVAILABLE')
  }
})

test('Windows sandbox status classification covers credentials, rules, loopback mismatch, seclogon and versions', (): void => {
  assert.deepEqual(classifyWindowsSandboxStatus(readyProbe()), { required: true, installed: true, versionMatches: true, message: 'Windows 沙箱组件已安装' })
  assert.equal(classifyWindowsSandboxStatus(readyProbe({ provisioned: false })).installed, false)
  assert.match(classifyWindowsSandboxStatus(readyProbe({ provisioned: false })).message, /尚未安装/u)

  const missingCredential = classifyWindowsSandboxStatus(readyProbe({ credPresent: false }))
  assert.equal(missingCredential.installed, false)
  assert.match(missingCredential.message, /凭据/u)

  const cannotRead = classifyWindowsSandboxStatus(readyProbe({ wfpState: 'cannot-read' }))
  assert.equal(cannotRead.installed, true)
  assert.equal(cannotRead.versionMatches, true)

  const missingRules = classifyWindowsSandboxStatus(readyProbe({ wfpState: 'absent' }))
  assert.equal(missingRules.installed, false)
  assert.match(missingRules.message, /网络隔离规则未安装/u)

  const loopbackMismatch = classifyWindowsSandboxStatus(readyProbe({ wfpState: 'loopback-mismatch' }))
  assert.equal(loopbackMismatch.installed, false)
  assert.equal(loopbackMismatch.message, 'Windows 网络隔离规则配置不匹配，需要重新运行安装')

  for (const wfpState of ['installed', 'cannot-read'] as const) {
    const loopbackAllowed = classifyWindowsSandboxStatus(readyProbe({ wfpState, allowLoopback: true }))
    assert.equal(loopbackAllowed.installed, false)
    assert.equal(loopbackAllowed.versionMatches, true)
    assert.equal(loopbackAllowed.message, 'Windows 网络隔离规则配置不匹配，需要重新运行安装')
    assert.equal(classifyWindowsSandboxStatus(readyProbe({ wfpState, allowLoopback: false })).installed, true)
  }

  for (const seclogon of ['disabled', 'missing'] as const) {
    const unavailable = classifyWindowsSandboxStatus(readyProbe({ seclogon }))
    assert.equal(unavailable.installed, false)
    assert.match(unavailable.message, /seclogon/u)
  }
  for (const seclogon of ['ok', 'cannot-read', undefined] as const) assert.equal(classifyWindowsSandboxStatus(readyProbe({ seclogon })).installed, true)

  const versionUndefined = classifyWindowsSandboxStatus(readyProbe({ markerVersion: 7 }))
  assert.equal(versionUndefined.versionMatches, true)
  assert.equal(versionUndefined.installed, true)

  const mismatch = classifyWindowsSandboxStatus(readyProbe({ markerVersion: 2, setupVersion: 3 }))
  assert.equal(mismatch.versionMatches, false)
  assert.equal(mismatch.installed, true)
  assert.match(mismatch.message, /版本不匹配/u)

  const missingMarker = classifyWindowsSandboxStatus(readyProbe({ setupVersion: 3 }))
  assert.equal(missingMarker.versionMatches, false)
  assert.match(missingMarker.message, /版本不匹配/u)
})
