import assert from 'node:assert/strict'
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { AutomationApiSettings, LocalInput, LocalScopeInput } from '@workspace/shared/shell'
import { localMethods } from '@workspace/shared/shell'
import {
  createAutomationApi,
  AUTOMATION_API_BODY_LIMIT,
  AUTOMATION_API_HOST,
  AUTOMATION_API_RATE_LIMIT,
  AUTOMATION_API_RATE_WINDOW_MS,
  isLoopbackRemoteAddress,
} from '../src/automation/api/automation-api.ts'
import { createAutomationApiScheduleManager } from '../src/app/automation-api-schedules.ts'
import { openAutomationApiStorage } from '../src/automation/api/automation-api-storage.ts'
import { createBuiltinPlugins } from '../src/app/plugin-runtime.ts'
import { openProfileResources } from '../src/app/profile-resources.ts'
import { saveAutomationApiGuarded } from '../src/app/privileged-actions/index.ts'
import { createProfileController } from '../src/app/profile-controller.ts'
import { initializeProfile, localDirectory, type LocalIdentity } from '../src/profile/directory.ts'
import { collectBackup } from '../src/storage/local-backup-collect.ts'
import { restoreBackup, verifyBackup, writeBackup } from '../src/storage/local-backup.ts'
import { StorageRecoveryError } from '../src/storage/local-error.ts'
import type { SecretCrypto } from '../src/storage/credential-storage.ts'
import { createFakeIpcMain, createFakeWindow, createTrustedRecorder, loadMainIpcBundle } from './fixtures/authorization.ts'
import { openInboxProfile } from './fixtures/inbox.ts'
import { openScheduleProfileFixture } from './fixtures/schedule-profile.ts'
import { createSession, listSessions } from '../src/sessions/session-manager.ts'
import { openScheduleServiceFixture, scheduleNewSessionTarget } from './fixtures/schedule-service.ts'
import { snapshotEnvelope } from '../src/storage/envelope.ts'

const identity: LocalIdentity = { profileId: 'automation-api', deviceId: 'device' }

const fakeCrypto = (available: boolean, backend = 'keychain'): SecretCrypto => ({
  isAsyncEncryptionAvailable: async (): Promise<boolean> => available,
  getSelectedStorageBackend: () => backend,
  encryptStringAsync: async (value: string): Promise<Buffer> => {
    if (!available) throw new Error('Protected storage unavailable')
    return Buffer.from(`enc:${value}`, 'utf8')
  },
  decryptStringAsync: async (value: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }> => {
    if (!available) throw new Error('Protected storage unavailable')
    const text = value.toString('utf8')
    if (!text.startsWith('enc:')) throw new Error('Invalid protected token')
    return { result: text.slice(4), shouldReEncrypt: false }
  },
})

const availablePort = async (): Promise<number> => {
  const server = createServer()
  await new Promise<void>((resolve, reject): void => {
    server.once('error', reject)
    server.listen(0, AUTOMATION_API_HOST, (): void => resolve())
  })
  const port = (server.address() as AddressInfo).port
  await new Promise<void>((resolve): void => {
    server.close((): void => resolve())
  })
  return port
}

const occupyPort = async (): Promise<{ port: number; close: () => Promise<void> }> => {
  const server: Server = createServer((_request, response): void => {
    response.writeHead(503).end()
  })
  await new Promise<void>((resolve, reject): void => {
    server.once('error', reject)
    server.listen(0, AUTOMATION_API_HOST, (): void => resolve())
  })
  const port = (server.address() as AddressInfo).port
  return {
    port,
    close: async (): Promise<void> => {
      await new Promise<void>((resolve): void => {
        server.close((): void => resolve())
      })
    },
  }
}

const occupySpecificPort = async (port: number): Promise<{ close: () => Promise<void> }> => {
  const server: Server = createServer((_request, response): void => {
    response.writeHead(503).end()
  })
  await new Promise<void>((resolve, reject): void => {
    server.once('error', reject)
    server.listen(port, AUTOMATION_API_HOST, (): void => resolve())
  })
  return {
    close: async (): Promise<void> => {
      await new Promise<void>((resolve): void => {
        server.close((): void => resolve())
      })
    },
  }
}

const openProfile = async (directory: string, crypto: SecretCrypto) => {
  initializeProfile(directory, identity)
  const opened = await openProfileResources(createBuiltinPlugins(), directory, identity, crypto, 'darwin', (): void => {}, { allowFakeModel: true })
  return {
    identity,
    profileDirectory: localDirectory(directory, identity),
    resources: opened.resources,
    storage: opened.storage,
    close: async (): Promise<void> => {
      await opened.storage.seal()
      await opened.storage.release()
    },
  }
}

const controllerFor = (resources: Awaited<ReturnType<typeof openProfile>>['resources']) => ({
  use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => operation(resources),
})

const apiInput = (
  resources: Awaited<ReturnType<typeof openProfile>>['resources'],
  settings: Omit<AutomationApiSettings, 'manageSchedules'> & { manageSchedules?: boolean },
  expectedRevision = resources.automationApi.view(resources.scope).revision,
  rotateToken = false,
): LocalInput<'saveAutomationApi'> => ({
  ...resources.scope,
  expectedRevision,
  settings: { ...settings, manageSchedules: settings.manageSchedules ?? false },
  ...(rotateToken ? { rotateToken: true } : {}),
})

const enableApi = async (
  service: ReturnType<typeof createAutomationApi>,
  port: number,
  expectedRevision: number,
  rotateToken = false,
  manageSchedules = false,
): Promise<{ view: ReturnType<typeof service.view>; token?: string }> =>
  service.save({
    scopeId: 'scope',
    generation: 'generation',
    expectedRevision,
    settings: { enabled: true, port, manageSchedules },
    ...(rotateToken ? { rotateToken: true } : {}),
  })

const quick = async <T>(promise: Promise<T>): Promise<T> => {
  const timeout = new Promise<never>((_resolve, reject): void => {
    const timer = setTimeout((): void => reject(new Error('operation was blocked by slow I/O')), 1500)
    timer.unref()
  })
  return Promise.race([promise, timeout])
}

const rawHttp = (
  base: string,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> =>
  new Promise((resolve, reject) => {
    const request = httpRequest(`${base}${path}`, { method: options.method ?? 'POST', headers: options.headers ?? {} }, (response): void => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string): void => {
        body += chunk
      })
      response.on('end', (): void => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }))
    })
    request.on('error', reject)
    if (options.body !== undefined) request.write(options.body)
    request.end()
  })

const startSlowBody = (base: string, path: string, headers: Record<string, string>) => {
  const request = httpRequest(`${base}${path}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' } })
  const outcome = new Promise<{ kind: 'response'; status: number; headers: IncomingHttpHeaders; body: string } | { kind: 'closed' }>((resolve): void => {
    let responded = false
    request.on('response', (response): void => {
      responded = true
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string): void => {
        body += chunk
      })
      response.on('end', (): void => resolve({ kind: 'response', status: response.statusCode ?? 0, headers: response.headers, body }))
    })
    request.on('error', (): void => {
      if (!responded) resolve({ kind: 'closed' })
    })
    request.on('close', (): void => {
      if (!responded) resolve({ kind: 'closed' })
    })
  })
  request.write('{"')
  return { request, outcome }
}

const expectSecurityHeaders = (headers: IncomingHttpHeaders): void => {
  assert.equal(headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(headers['cache-control'], 'no-store')
  assert.equal(headers['x-content-type-options'], 'nosniff')
  assert.equal(headers['access-control-allow-origin'], undefined)
}

const tick = (milliseconds = 20): Promise<void> =>
  new Promise((resolve): void => {
    setTimeout(resolve, milliseconds)
  })

test('automation API settings confirmation shows security boundaries, cancels without changes and fails closed on unavailable/revision/invalid port', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-automation-api-guard-'))
  const opened = await openProfile(directory, fakeCrypto(false))
  context.after(async (): Promise<void> => {
    await opened.close().catch((): void => {})
    await rm(directory, { recursive: true, force: true })
  })
  const { resources, profileDirectory } = opened
  const port = await availablePort()
  const initial = resources.automationApi.view(resources.scope)
  assert.deepEqual(initial, { revision: 0, enabled: false, port: 4789, manageSchedules: false, running: false, boundPort: null, tokenConfigured: false, tokenHint: null })

  const denied = createTrustedRecorder(() => false)
  await assert.rejects(saveAutomationApiGuarded(controllerFor(resources) as never, denied.trusted, apiInput(resources, { enabled: true, port })), /取消/)
  assert.equal(denied.requests.length, 1)
  assert.equal(denied.requests[0]!.kind, 'automation-api')
  const detail = denied.requests[0]!.detail
  for (const expected of [
    '启用状态：已停用 → 已启用',
    `监听端口：${port}`,
    '127.0.0.1',
    'Bearer token',
    '不能创建、修改或删除日程',
    '不能触发事件触发器',
    '轮换令牌：否',
    '一次性显示',
    '旧令牌立即失效',
    '系统受保护存储不可用',
    '当前 Profile 生命周期内存',
    '不进入本地备份',
  ]) {
    assert.ok(detail.includes(expected), `confirmation missing: ${expected}`)
  }
  assert.deepEqual(resources.automationApi.view(resources.scope), initial)

  const unavailable: { confirm: () => Promise<boolean> } = {
    confirm: async (): Promise<boolean> => {
      throw new Error('原生确认窗口不可用')
    },
  }
  await assert.rejects(saveAutomationApiGuarded(controllerFor(resources) as never, unavailable as never, apiInput(resources, { enabled: true, port })), /原生确认窗口不可用/)
  assert.deepEqual(resources.automationApi.view(resources.scope), initial)

  const stale = createTrustedRecorder(() => true)
  await assert.rejects(saveAutomationApiGuarded(controllerFor(resources) as never, stale.trusted, apiInput(resources, { enabled: true, port }, initial.revision + 9)), /已变化/)
  assert.equal(stale.requests.length, 0)
  await assert.rejects(saveAutomationApiGuarded(controllerFor(resources) as never, stale.trusted, apiInput(resources, { enabled: true, port: 80 })), /端口必须为 1024-65535/)
  assert.equal(stale.requests.length, 0)

  const allow = createTrustedRecorder(() => true)
  const enabled = await saveAutomationApiGuarded(controllerFor(resources) as never, allow.trusted, apiInput(resources, { enabled: true, port }))
  assert.equal(allow.requests.length, 1)
  assert.ok(enabled.token && enabled.token.length >= 32)
  assert.deepEqual(
    {
      enabled: enabled.view.enabled,
      port: enabled.view.port,
      running: enabled.view.running,
      boundPort: enabled.view.boundPort,
      tokenConfigured: enabled.view.tokenConfigured,
      tokenHint: enabled.view.tokenHint,
    },
    { enabled: true, port, running: true, boundPort: port, tokenConfigured: true, tokenHint: `••••${enabled.token.slice(-4)}` },
  )
  assert.equal(enabled.view.tokenHint?.includes(enabled.token), false)
  const storeText = await readFile(join(profileDirectory, 'automation-api.json'), 'utf8')
  assert.equal(storeText.includes(enabled.token), false, 'plaintext token must not be persisted in memory-only mode')

  const same = await saveAutomationApiGuarded(controllerFor(resources) as never, allow.trusted, apiInput(resources, { enabled: true, port }, enabled.view.revision))
  assert.equal(same.token, undefined)
  assert.equal(allow.requests.length, 1, 'unchanged enabled save needs no repeat confirmation')
  assert.equal(same.view.revision, enabled.view.revision + 1)

  const deniedRotate = createTrustedRecorder(() => false)
  await assert.rejects(saveAutomationApiGuarded(controllerFor(resources) as never, deniedRotate.trusted, apiInput(resources, { enabled: true, port }, same.view.revision, true)), /取消/)
  assert.equal(deniedRotate.requests.length, 1)
  assert.ok(deniedRotate.requests[0]!.detail.includes('轮换令牌：是'))
  assert.equal(resources.automationApi.view(resources.scope).revision, same.view.revision)

  const rotated = await saveAutomationApiGuarded(controllerFor(resources) as never, allow.trusted, apiInput(resources, { enabled: true, port }, same.view.revision, true))
  assert.ok(rotated.token && rotated.token !== enabled.token)
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${enabled.token}` } })).status, 401)
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${rotated.token}` } })).status, 200)

  const deniedDisable = createTrustedRecorder(() => false)
  const disabled = await saveAutomationApiGuarded(controllerFor(resources) as never, deniedDisable.trusted, apiInput(resources, { enabled: false, port }, rotated.view.revision))
  assert.equal(deniedDisable.requests.length, 0, 'disabling lowers authority and does not require confirmation')
  assert.equal(disabled.token, undefined)
  assert.deepEqual(
    { enabled: disabled.view.enabled, running: disabled.view.running, boundPort: disabled.view.boundPort, tokenConfigured: disabled.view.tokenConfigured, tokenHint: disabled.view.tokenHint },
    { enabled: false, running: false, boundPort: null, tokenConfigured: false, tokenHint: null },
  )
  await assert.rejects(fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${rotated.token}` } }))

  const stopRotateTrusted = createTrustedRecorder(() => true)
  const stopRotated = await saveAutomationApiGuarded(controllerFor(resources) as never, stopRotateTrusted.trusted, apiInput(resources, { enabled: false, port }, disabled.view.revision, true))
  assert.equal(stopRotateTrusted.requests.length, 1)
  assert.equal(stopRotateTrusted.requests[0]!.kind, 'automation-api')
  assert.equal(stopRotateTrusted.requests[0]!.title, '轮换令牌并保持停用')
  assert.equal(stopRotateTrusted.requests[0]!.message, '允许轮换本地自动化 HTTP API 令牌并保持停用吗？')
  assert.equal(stopRotateTrusted.requests[0]!.confirmLabel, '轮换令牌并保持停用')
  assert.ok(stopRotateTrusted.requests[0]!.detail.includes('轮换后服务状态：保持停用，不启动监听'))
  assert.ok(stopRotated.token && stopRotated.token !== rotated.token)
  assert.deepEqual(
    {
      enabled: stopRotated.view.enabled,
      running: stopRotated.view.running,
      boundPort: stopRotated.view.boundPort,
      tokenConfigured: stopRotated.view.tokenConfigured,
      tokenHint: stopRotated.view.tokenHint,
    },
    { enabled: false, running: false, boundPort: null, tokenConfigured: true, tokenHint: `••••${stopRotated.token.slice(-4)}` },
  )
  await assert.rejects(fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${stopRotated.token}` } }))

  const reenabled = await saveAutomationApiGuarded(controllerFor(resources) as never, allow.trusted, apiInput(resources, { enabled: true, port }, stopRotated.view.revision))
  assert.equal(reenabled.token, undefined, 're-enabling reuses the current token without a one-time plaintext return')
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${stopRotated.token}` } })).status, 200)
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${rotated.token}` } })).status, 401)
  const occupied = await occupyPort()
  context.after(async (): Promise<void> => {
    await occupied.close()
  })
  const conflictTrusted = createTrustedRecorder(() => true)
  await assert.rejects(
    saveAutomationApiGuarded(controllerFor(resources) as never, conflictTrusted.trusted, apiInput(resources, { enabled: true, port: occupied.port }, reenabled.view.revision)),
    /无法监听 127\.0\.0\.1/,
  )
  const afterConflict = resources.automationApi.view(resources.scope)
  assert.equal(afterConflict.revision, reenabled.view.revision)
  assert.equal(afterConflict.port, port)
  assert.equal(afterConflict.running, true)
  assert.equal(afterConflict.boundPort, port)
  assert.equal(afterConflict.tokenConfigured, true)
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${stopRotated.token}` } })).status, 200)
})

test('automation API guarded binding rejects revision/state drift during confirmation without writing', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-automation-api-drift-'))
  const opened = await openProfile(directory, fakeCrypto(false))
  context.after(async (): Promise<void> => {
    await opened.close().catch((): void => {})
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const port = await availablePort()
  const requests: { kind: string }[] = []
  const drifting = {
    confirm: async (request: { kind: string }): Promise<boolean> => {
      requests.push(request)
      await resources.automationApi.save({ ...resources.scope, expectedRevision: 0, settings: { enabled: false, port: 4789, manageSchedules: false } })
      return true
    },
  }
  await assert.rejects(saveAutomationApiGuarded(controllerFor(resources) as never, drifting as never, apiInput(resources, { enabled: true, port })), /已变化|重新确认/)
  assert.equal(requests.length, 1)
  const view = resources.automationApi.view(resources.scope)
  assert.equal(view.revision, 1)
  assert.equal(view.enabled, false)
  assert.equal(view.running, false)
  assert.equal(view.tokenConfigured, false)
  await assert.rejects(fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: 'Bearer unused' } }))
})

test('automation API port schema accepts 1024/65535 boundaries and rejects out-of-range ports', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-automation-api-ports-'))
  const storage = await openAutomationApiStorage(directory, fakeCrypto(true), 'darwin', (): void => {})
  const service = createAutomationApi({ storage, guard: (): void => {}, schedules: () => undefined })
  context.after(async (): Promise<void> => {
    await service.close().catch((): void => {})
    await rm(directory, { recursive: true, force: true })
  })
  for (const port of [1024, 65535]) {
    const saved = await service.save({ scopeId: 'scope', generation: 'generation', expectedRevision: storageRevision(service), settings: { enabled: false, port, manageSchedules: false } })
    assert.equal(saved.view.port, port)
    assert.equal(saved.view.running, false)
    assert.equal(saved.view.boundPort, null)
  }
  const revision = storageRevision(service)
  await assert.rejects(service.save({ scopeId: 'scope', generation: 'generation', expectedRevision: revision, settings: { enabled: false, port: 1023, manageSchedules: false } }))
  await assert.rejects(service.save({ scopeId: 'scope', generation: 'generation', expectedRevision: revision, settings: { enabled: false, port: 65536, manageSchedules: false } }))
  assert.equal(storageRevision(service), revision)
})

test('protected automation API token persists encrypted, survives reload, excludes backup and does not start after reload without decryptable token', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-automation-api-persist-'))
  const backupParent = await mkdtemp(join(tmpdir(), 'TwilightHarness-automation-api-backup-'))
  let active: Awaited<ReturnType<typeof openProfile>> | undefined
  context.after(async (): Promise<void> => {
    await active?.close().catch((): void => {})
    await rm(directory, { recursive: true, force: true })
    await rm(backupParent, { recursive: true, force: true })
  })
  active = await openProfile(directory, fakeCrypto(true))
  const port = await availablePort()
  const first = active
  const { trusted } = createTrustedRecorder(() => true)
  const enabled = await saveAutomationApiGuarded(controllerFor(first.resources) as never, trusted, apiInput(first.resources, { enabled: true, port }))
  assert.ok(enabled.token)
  const token = enabled.token
  const raw = await readFile(join(first.profileDirectory, 'automation-api.json'), 'utf8')
  assert.equal(raw.includes(token), false, 'encrypted store must not contain plaintext token')
  assert.ok(raw.includes(Buffer.from(`enc:${token}`, 'utf8').toString('base64')), 'token stored as encrypted ciphertext')
  assert.equal(first.resources.automationApi.protectedStorage(), true)
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${token}` } })).status, 200)

  const backupFiles = collectBackup(first.profileDirectory, (): void => {}, first.resources.historyRoot)
  assert.equal(
    [...backupFiles.keys()].some((path): boolean => path.includes('automation-api')),
    false,
  )
  const backupPath = writeBackup(first.profileDirectory, backupParent, identity, '0.0.1')
  const manifest = verifyBackup(backupPath, '0.0.1')
  assert.equal(
    manifest.files.some((file): boolean => file.path.includes('automation-api')),
    false,
  )

  const restoreParent = await mkdtemp(join(tmpdir(), 'TwilightHarness-automation-api-restore-'))
  const restoredUserData = await mkdtemp(join(tmpdir(), 'TwilightHarness-automation-api-restored-user-'))
  context.after(async (): Promise<void> => {
    await rm(restoreParent, { recursive: true, force: true })
    await rm(restoredUserData, { recursive: true, force: true })
  })
  const restored = restoreBackup(backupPath, restoreParent, identity, '0.0.1')
  initializeProfile(restoredUserData, identity)
  await cp(restored, localDirectory(restoredUserData, identity), { recursive: true })
  const restoredOpened = await openProfileResources(createBuiltinPlugins(), restoredUserData, identity, fakeCrypto(true), 'darwin', (): void => {}, { allowFakeModel: true })
  assert.deepEqual(restoredOpened.resources.automationApi.view(restoredOpened.resources.scope), {
    revision: 0,
    enabled: false,
    port: 4789,
    manageSchedules: false,
    running: false,
    boundPort: null,
    tokenConfigured: false,
    tokenHint: null,
  })
  await restoredOpened.storage.seal()
  await restoredOpened.storage.release()

  await first.resources.automationApi.suspend()
  assert.equal(first.resources.automationApi.view(first.resources.scope).running, false)
  await assert.rejects(fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${token}` } }))
  await first.resources.automationApi.resume()
  assert.equal(first.resources.automationApi.view(first.resources.scope).running, true)
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${token}` } })).status, 200)
  await first.close()
  active = undefined
  await assert.rejects(fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${token}` } }))

  const reloaded = await openProfile(directory, fakeCrypto(true))
  active = reloaded
  const view = reloaded.resources.automationApi.view(reloaded.resources.scope)
  assert.equal(view.enabled, true)
  assert.equal(view.port, port)
  assert.equal(view.running, false)
  assert.equal(view.tokenConfigured, true)
  assert.equal(view.tokenHint, `••••${token.slice(-4)}`)
  await reloaded.resources.automationApi.resume()
  assert.equal(reloaded.resources.automationApi.view(reloaded.resources.scope).running, true)
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${token}` } })).status, 200)
  await reloaded.close()
  active = undefined

  const unavailable = await openProfile(directory, fakeCrypto(false))
  active = unavailable
  const locked = unavailable.resources.automationApi.view(unavailable.resources.scope)
  assert.equal(locked.enabled, true)
  assert.equal(locked.running, false)
  assert.equal(locked.tokenConfigured, false)
  assert.equal(locked.tokenHint, null)
  await unavailable.resources.automationApi.resume()
  assert.equal(unavailable.resources.automationApi.view(unavailable.resources.scope).running, false)
  await assert.rejects(fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${token}` } }))

  const regeneratedTrusted = createTrustedRecorder(() => true)
  const regenerated = await saveAutomationApiGuarded(controllerFor(unavailable.resources) as never, regeneratedTrusted.trusted, apiInput(unavailable.resources, { enabled: true, port }))
  assert.ok(regenerated.token)
  assert.equal(regeneratedTrusted.requests.length, 1, 'restoring a missing token requires confirmation')
  assert.equal(regenerated.view.tokenConfigured, true)
  assert.equal(regenerated.view.running, true)
  const memoryRaw = await readFile(join(unavailable.profileDirectory, 'automation-api.json'), 'utf8')
  assert.equal(memoryRaw.includes(regenerated.token!), false)
  await unavailable.close()
  active = undefined

  const memoryReload = await openProfile(directory, fakeCrypto(false))
  active = memoryReload
  const memoryView = memoryReload.resources.automationApi.view(memoryReload.resources.scope)
  assert.equal(memoryView.enabled, true)
  assert.equal(memoryView.tokenConfigured, false, 'memory-only token never persists across profile reload')
  assert.equal(memoryView.running, false)
  await memoryReload.close()
  active = undefined

  const disabled = await openProfile(directory, fakeCrypto(false))
  active = disabled
  const disableTrusted = createTrustedRecorder(() => false)
  await saveAutomationApiGuarded(controllerFor(disabled.resources) as never, disableTrusted.trusted, apiInput(disabled.resources, { enabled: false, port }))
  assert.equal(disableTrusted.requests.length, 0)
  assert.equal(disabled.resources.automationApi.view(disabled.resources.scope).tokenConfigured, false)
  await disabled.close()
  active = undefined
  const final = await openProfile(directory, fakeCrypto(false))
  active = final
  assert.equal(final.resources.automationApi.view(final.resources.scope).enabled, false)
  assert.equal(final.resources.automationApi.view(final.resources.scope).tokenConfigured, false)
})

test('protected automation API disable, re-enable and rotate clear old ciphertext and old tokens fail 401', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-automation-api-protected-rotate-'))
  const opened = await openProfile(directory, fakeCrypto(true))
  context.after(async (): Promise<void> => {
    await opened.close().catch((): void => {})
    await rm(directory, { recursive: true, force: true })
  })
  const { resources, profileDirectory } = opened
  const port = await availablePort()
  const allow = createTrustedRecorder(() => true)
  const enabled = await saveAutomationApiGuarded(controllerFor(resources) as never, allow.trusted, apiInput(resources, { enabled: true, port }))
  assert.ok(enabled.token)
  const token1 = enabled.token
  const storePath = join(profileDirectory, 'automation-api.json')
  const cipher1 = Buffer.from(`enc:${token1}`, 'utf8').toString('base64')
  assert.ok((await readFile(storePath, 'utf8')).includes(cipher1))

  await saveAutomationApiGuarded(controllerFor(resources) as never, createTrustedRecorder(() => false).trusted, apiInput(resources, { enabled: false, port }, enabled.view.revision))
  const afterDisable = await readFile(storePath, 'utf8')
  assert.equal(afterDisable.includes(cipher1), false, 'disable removes old encrypted token')
  assert.equal(afterDisable.includes(token1), false)
  await assert.rejects(fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${token1}` } }))

  const reenabled = await saveAutomationApiGuarded(controllerFor(resources) as never, allow.trusted, apiInput(resources, { enabled: true, port }))
  assert.ok(reenabled.token && reenabled.token !== token1)
  const token2 = reenabled.token
  const cipher2 = Buffer.from(`enc:${token2}`, 'utf8').toString('base64')
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${token1}` } })).status, 401)
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${token2}` } })).status, 200)
  assert.equal((await readFile(storePath, 'utf8')).includes(cipher1), false)
  assert.ok((await readFile(storePath, 'utf8')).includes(cipher2))

  const rotated = await saveAutomationApiGuarded(controllerFor(resources) as never, allow.trusted, apiInput(resources, { enabled: true, port }, reenabled.view.revision, true))
  assert.ok(rotated.token && rotated.token !== token2)
  const token3 = rotated.token
  const cipher3 = Buffer.from(`enc:${token3}`, 'utf8').toString('base64')
  const afterRotate = await readFile(storePath, 'utf8')
  assert.equal(afterRotate.includes(cipher2), false, 'rotate replaces old ciphertext')
  assert.equal(afterRotate.includes(token2), false)
  assert.ok(afterRotate.includes(cipher3))
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${token2}` } })).status, 401)
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${token3}` } })).status, 200)
})

test('automation API storage commit failures roll back listener changes and preserve the old service/token', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-automation-api-commit-fail-'))
  const storage = await openAutomationApiStorage(directory, fakeCrypto(true), 'darwin', (): void => {})
  const originalCommit = storage.commit.bind(storage)
  let failNext = false
  storage.commit = async (expectedRevision, guard, next, tokenUpdate) => {
    if (failNext) {
      failNext = false
      throw new StorageRecoveryError('injected commit failure')
    }
    return originalCommit(expectedRevision, guard, next, tokenUpdate)
  }
  const service = createAutomationApi({ storage, guard: (): void => {}, schedules: () => undefined })
  context.after(async (): Promise<void> => {
    await service.close().catch((): void => {})
    await rm(directory, { recursive: true, force: true })
  })
  const port = await availablePort()
  failNext = true
  await assert.rejects(service.save({ scopeId: 'scope', generation: 'generation', expectedRevision: 0, settings: { enabled: true, port, manageSchedules: false } }), /injected commit failure/)
  const afterInitialFailure = service.view({ scopeId: 'scope', generation: 'generation' })
  assert.deepEqual(
    {
      revision: afterInitialFailure.revision,
      enabled: afterInitialFailure.enabled,
      port: afterInitialFailure.port,
      running: afterInitialFailure.running,
      boundPort: afterInitialFailure.boundPort,
      tokenConfigured: afterInitialFailure.tokenConfigured,
      tokenHint: afterInitialFailure.tokenHint,
    },
    { revision: 0, enabled: false, port: 4789, running: false, boundPort: null, tokenConfigured: false, tokenHint: null },
  )
  await assert.rejects(fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: 'Bearer unused' } }))

  const enabled = await service.save({ scopeId: 'scope', generation: 'generation', expectedRevision: 0, settings: { enabled: true, port, manageSchedules: false } })
  assert.ok(enabled.token)
  const token = enabled.token
  assert.equal(enabled.view.running, true)
  failNext = true
  await assert.rejects(
    service.save({ scopeId: 'scope', generation: 'generation', expectedRevision: enabled.view.revision, settings: { enabled: true, port, manageSchedules: false }, rotateToken: true }),
    /injected commit failure/,
  )
  const afterRotateFailure = service.view({ scopeId: 'scope', generation: 'generation' })
  assert.equal(afterRotateFailure.revision, enabled.view.revision)
  assert.equal(afterRotateFailure.running, true)
  assert.equal(afterRotateFailure.boundPort, port)
  assert.equal(afterRotateFailure.tokenHint, enabled.view.tokenHint)
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${token}` } })).status, 200)
  const rotated = await service.save({
    scopeId: 'scope',
    generation: 'generation',
    expectedRevision: enabled.view.revision,
    settings: { enabled: true, port, manageSchedules: false },
    rotateToken: true,
  })
  assert.ok(rotated.token && rotated.token !== token)
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${token}` } })).status, 401)
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${rotated.token}` } })).status, 200)
})

test('automation API protected reload with an occupied configured port opens not running and recovers after the port is released', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-automation-api-reload-busy-'))
  let second: ReturnType<typeof createAutomationApi> | undefined
  let blocker: { close: () => Promise<void> } | undefined
  context.after(async (): Promise<void> => {
    await second?.close().catch((): void => {})
    await blocker?.close().catch((): void => {})
    await rm(directory, { recursive: true, force: true })
  })
  const port = await availablePort()
  const firstStorage = await openAutomationApiStorage(directory, fakeCrypto(true), 'darwin', (): void => {})
  const first = createAutomationApi({ storage: firstStorage, guard: (): void => {}, schedules: () => undefined })
  const enabled = await first.save({ scopeId: 'scope', generation: 'generation', expectedRevision: 0, settings: { enabled: true, port, manageSchedules: false } })
  assert.ok(enabled.token)
  assert.equal(enabled.view.running, true)
  const token = enabled.token
  await first.close()

  blocker = await occupySpecificPort(port)
  const secondStorage = await openAutomationApiStorage(directory, fakeCrypto(true), 'darwin', (): void => {})
  second = createAutomationApi({ storage: secondStorage, guard: (): void => {}, schedules: () => undefined })
  const occupied = second.view({ scopeId: 'scope', generation: 'generation' })
  assert.equal(occupied.enabled, true)
  assert.equal(occupied.port, port)
  assert.equal(occupied.running, false)
  assert.equal(occupied.boundPort, null)
  assert.equal(occupied.tokenConfigured, true)
  assert.equal(occupied.tokenHint, `••••${token.slice(-4)}`)
  await assert.rejects(second.resume(), /无法监听 127\.0\.0\.1/)
  assert.equal(second.view({ scopeId: 'scope', generation: 'generation' }).running, false)
  await blocker.close()
  blocker = undefined
  await second.resume()
  const recovered = second.view({ scopeId: 'scope', generation: 'generation' })
  assert.equal(recovered.running, true)
  assert.equal(recovered.boundPort, port)
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${token}` } })).status, 200)
  await second.close()
  second = undefined
})

test('automation API recover preserves a memory-only token until the Profile lifecycle closes', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-automation-api-memory-recover-'))
  const storage = await openAutomationApiStorage(directory, fakeCrypto(false), 'darwin', (): void => {})
  const service = createAutomationApi({ storage, guard: (): void => {}, schedules: () => undefined })
  context.after(async (): Promise<void> => {
    await service.close().catch((): void => {})
    await rm(directory, { recursive: true, force: true })
  })
  const port = await availablePort()
  const enabled = await service.save({ scopeId: 'scope', generation: 'generation', expectedRevision: 0, settings: { enabled: true, port, manageSchedules: false } })
  assert.ok(enabled.token)
  const token = enabled.token
  await service.suspend()
  await service.recover()
  const recovered = service.view({ scopeId: 'scope', generation: 'generation' })
  assert.equal(recovered.enabled, true)
  assert.equal(recovered.running, false)
  assert.equal(recovered.tokenConfigured, true)
  assert.equal(recovered.tokenHint, `••••${token.slice(-4)}`)
  await service.resume()
  assert.equal(service.view({ scopeId: 'scope', generation: 'generation' }).running, true)
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${token}` } })).status, 200)
})

const openHttpApiFixture = async (context: TestContext, options: { requestTimeoutMs?: number; now?: () => number } = {}) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-automation-api-http-'))
  const storage = await openAutomationApiStorage(directory, fakeCrypto(true), 'darwin', (): void => {})
  const service = createAutomationApi({
    storage,
    guard: (): void => {},
    schedules: () => f.schedules,
    ...(options.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
    ...(options.now ? { now: options.now } : {}),
  })
  context.after(async (): Promise<void> => {
    await service.close().catch((): void => {})
    await rm(directory, { recursive: true, force: true })
  })
  const port = await availablePort()
  const enabled = await enableApi(service, port, 0)
  assert.ok(enabled.token)
  return { f, service, storage, directory, port, token: enabled.token, base: `http://127.0.0.1:${port}` }
}

test('automation HTTP API enforces loopback bearer auth, Origin/method/body/path limits, rotation invalidation and rate limits', async (context: TestContext): Promise<void> => {
  const fixture = await openHttpApiFixture(context)
  const { service, port, base, token } = fixture
  const auth = { authorization: `Bearer ${token}` }
  assert.equal(AUTOMATION_API_HOST, '127.0.0.1')
  assert.equal(isLoopbackRemoteAddress('127.0.0.1'), true)
  assert.equal(isLoopbackRemoteAddress('::1'), true)
  assert.equal(isLoopbackRemoteAddress('::ffff:127.0.0.1'), true)
  assert.equal(isLoopbackRemoteAddress('192.168.1.2'), false)
  assert.equal(isLoopbackRemoteAddress('::'), false)

  const unauthorized = await fetch(`${base}/v1/health`)
  assert.equal(unauthorized.status, 401)
  assert.equal(unauthorized.headers.get('cache-control'), 'no-store')
  assert.equal(unauthorized.headers.get('content-type'), 'application/json; charset=utf-8')
  assert.equal(unauthorized.headers.get('access-control-allow-origin'), null)
  const unauthorizedBody = (await unauthorized.json()) as { ok: boolean; error: { code: string } }
  assert.equal(unauthorizedBody.ok, false)
  assert.equal(unauthorizedBody.error.code, 'unauthorized')
  assert.equal((await fetch(`${base}/v1/health`, { headers: { authorization: 'Bearer wrong' } })).status, 401)
  assert.equal((await fetch(`${base}/v1/health`, { headers: { authorization: 'Basic abc' } })).status, 401)
  const health = await fetch(`${base}/v1/health`, { headers: auth })
  assert.equal(health.status, 200)
  assert.deepEqual(await health.json(), { ok: true })
  assert.equal(health.headers.get('access-control-allow-origin'), null)

  const origin = await fetch(`${base}/v1/health`, { headers: { ...auth, origin: 'http://evil.example' } })
  assert.equal(origin.status, 403)
  assert.equal(origin.headers.get('access-control-allow-origin'), null)
  assert.equal(((await origin.json()) as { error: { code: string } }).error.code, 'forbidden')

  const postHealth = await fetch(`${base}/v1/health`, { method: 'POST', headers: auth })
  assert.equal(postHealth.status, 405)
  assert.equal(postHealth.headers.get('allow'), 'GET')
  const runPath = `${base}/v1/projects/project/schedules/${'missing'}/run`
  const getRun = await fetch(runPath, { headers: auth })
  assert.equal(getRun.status, 405)
  assert.equal(getRun.headers.get('allow'), 'POST')
  assert.equal((await fetch(`${base}/v1/unknown`, { headers: auth })).status, 404)
  const invalid = await fetch(`${base}/v1/projects/bad..id/schedules/s/run`, { method: 'POST', headers: auth, body: '{}' })
  assert.equal(invalid.status, 400)
  const missing = await fetch(runPath, { method: 'POST', headers: auth })
  assert.equal(missing.status, 404)
  const missingText = await missing.text()
  assert.equal(missingText.includes(token), false)
  assert.equal(missingText.includes(fixture.directory), false)
  assert.match(missingText, /"code":"not_found"/)

  const wrongType = await fetch(runPath, { method: 'POST', headers: { ...auth, 'content-type': 'text/plain' }, body: '{}' })
  assert.equal(wrongType.status, 415)
  assert.equal((await fetch(runPath, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{"extra":true}' })).status, 400)
  assert.equal((await fetch(runPath, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{' })).status, 400)
  assert.equal((await fetch(runPath, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: 'x'.repeat(17_000) })).status, 413)
  assert.equal((await fetch(runPath, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' })).status, 404)

  const rotated = await enableApi(service, port, storageRevision(service), true)
  assert.ok(rotated.token)
  assert.equal((await fetch(`${base}/v1/health`, { headers: auth })).status, 401)
  const freshHeaders = { authorization: `Bearer ${rotated.token}` }
  assert.equal((await fetch(`${base}/v1/health`, { headers: freshHeaders })).status, 200)
  const burst = await Promise.all(Array.from({ length: AUTOMATION_API_RATE_LIMIT - 1 }, (): Promise<Response> => fetch(`${base}/v1/health`, { headers: freshHeaders })))
  assert.ok(burst.every((response): boolean => response.status === 200))
  const limited = await fetch(`${base}/v1/health`, { headers: freshHeaders })
  assert.equal(limited.status, 429)
  assert.equal(((await limited.json()) as { error: { code: string } }).error.code, 'rate_limited')
  assert.equal(limited.headers.get('retry-after'), '60')

  const disabled = await service.save({ scopeId: 'scope', generation: 'generation', expectedRevision: storageRevision(service), settings: { enabled: false, port, manageSchedules: false } })
  assert.equal(disabled.view.running, false)
  await assert.rejects(fetch(`${base}/v1/health`, { headers: freshHeaders }))
})

const openHostHttpApiFixture = async (context: TestContext) => {
  const f = await openScheduleProfileFixture(context)
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-automation-api-host-http-'))
  const storage = await openAutomationApiStorage(directory, fakeCrypto(false), 'darwin', (): void => {})
  const manager = createAutomationApiScheduleManager(() => f.resources)
  const service = createAutomationApi({ storage, guard: (): void => {}, schedules: () => f.schedules, manage: () => manager })
  context.after(async (): Promise<void> => {
    await service.close().catch((): void => {})
    await rm(directory, { recursive: true, force: true })
  })
  const port = await availablePort()
  const enabled = await enableApi(service, port, 0)
  assert.ok(enabled.token)
  return { f, service, storage, directory, port, token: enabled.token, base: `http://127.0.0.1:${port}` }
}

const storageRevision = (service: ReturnType<typeof createAutomationApi>): number => service.view({ scopeId: 'scope', generation: 'generation' }).revision

const createRealApiSession = async (f: Awaited<ReturnType<typeof openScheduleProfileFixture>>) => {
  const prepared = { selection: f.model, route: f.resources.models.resolve(f.model).model, binding: f.route(), chatDocument: null }
  const created = await f.controller.create(f.project.id, { mode: 'real', model: f.model, prompt: 'API session' }, undefined, undefined, undefined, prepared)
  return f.resources.conversations.find(created.taskId)!
}

test('automation HTTP API runs schedules with source api, preserves one-shot/periodic/session/policy/overlap semantics, and returns sanitized errors', async (context: TestContext): Promise<void> => {
  const fixture = await openHttpApiFixture(context)
  const { f, service, base, token } = fixture
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  const launched: { source?: unknown }[] = []
  f.doubles.launch = async (_request, pending): Promise<{ taskId: string; sessionId: string }> => {
    launched.push({ source: pending.source })
    return { taskId: pending.runId, sessionId: `session-${pending.runId}` }
  }
  const post = async (projectId: string, scheduleId: string): Promise<Response> => fetch(`${base}/v1/projects/${projectId}/schedules/${scheduleId}/run`, { method: 'POST', headers: auth, body: '{}' })

  const periodic = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'API periodic', prompt: 'API periodic prompt', every_seconds: 3600 })
  const periodicBefore = f.task(periodic.id).record.scheduledAt
  const periodicResponse = await post('project', periodic.id)
  assert.equal(periodicResponse.status, 200)
  const periodicBody = (await periodicResponse.json()) as { ok: boolean; run: { source: string; status: string; taskId?: string } }
  assert.equal(periodicBody.ok, true)
  assert.equal(periodicBody.run.source, 'api')
  assert.equal(periodicBody.run.status, 'launched')
  assert.ok(periodicBody.run.taskId)
  assert.deepEqual(launched[0]!.source, 'api')
  const periodicTask = f.task(periodic.id)
  assert.equal(periodicTask.status, 'active')
  assert.equal(periodicTask.record.scheduledAt, periodicBefore)
  assert.equal(periodicTask.pendingLaunch, undefined)
  assert.equal(periodicTask.runs[0]!.source, 'api')
  assert.equal(f.records().find((record): boolean => record.scheduleId === periodic.id)?.source, 'api')

  const once = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'API once', prompt: 'API once prompt', after_seconds: 3600 })
  const onceResponse = await post('project', once.id)
  assert.equal(onceResponse.status, 200)
  assert.equal(((await onceResponse.json()) as { run: { source: string; status: string } }).run.source, 'api')
  assert.equal(f.task(once.id).status, 'inactive')
  const repeat = await post('project', once.id)
  assert.equal(repeat.status, 409)
  assert.match(await repeat.text(), /schedule_inactive/)

  const sessionSchedule = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'API session', prompt: 'API session prompt', every_seconds: 3600 })
  const sessionBefore = f.task(sessionSchedule.id).record.scheduledAt
  const sessionResponse = await post('project', sessionSchedule.id)
  assert.equal(sessionResponse.status, 200)
  const sessionBody = (await sessionResponse.json()) as { run: { source: string; status: string; sessionId?: string; messageId?: string } }
  assert.equal(sessionBody.run.source, 'api')
  assert.equal(sessionBody.run.status, 'launched')
  assert.equal(sessionBody.run.sessionId, 'session-1')
  assert.ok(sessionBody.run.messageId)
  assert.equal(f.task(sessionSchedule.id).record.scheduledAt, sessionBefore)
  assert.equal(f.delivered[0]!.prompt, 'API session prompt')
  assert.equal(f.records().find((record): boolean => record.scheduleId === sessionSchedule.id)?.source, 'api')

  const capped = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'API capped', prompt: 'Capped', every_seconds: 3600, policy: { maxRuns: 1 } })
  await f.store.commit(
    f.store.revision(),
    (): void => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((row) => (row.record.id === capped.id ? { ...row, completedRuns: 1 } : row)),
    }),
  )
  const cappedResponse = await post('project', capped.id)
  const cappedText = await cappedResponse.text()
  assert.equal(cappedResponse.status, 200, cappedText)
  const cappedBody = JSON.parse(cappedText) as { run: { source: string; status: string; reason?: string } }
  assert.equal(cappedBody.run.source, 'api')
  assert.equal(cappedBody.run.status, 'skipped')
  assert.equal(cappedBody.run.reason, 'maxRuns')
  assert.equal(f.task(capped.id).status, 'inactive')
  assert.equal(f.records().find((record): boolean => record.scheduleId === capped.id)?.source, 'api')

  const overlap = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'API overlap', prompt: 'Overlap', every_seconds: 3600 })
  await f.store.commit(
    f.store.revision(),
    (): void => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((row) =>
        row.record.id === overlap.id
          ? {
              ...row,
              runs: [
                {
                  runId: 'prior',
                  source: 'timer' as const,
                  occurrenceAt: '2025-12-31T23:59:00.000Z',
                  startedAt: '2025-12-31T23:59:01.000Z',
                  status: 'launched' as const,
                  taskId: 'running-task',
                  sessionId: 'running-task',
                },
              ],
            }
          : row,
      ),
    }),
  )
  f.doubles.inspect = () => ({ exists: true, taskId: 'running-task', phase: 'running' })
  const launchesBeforeOverlap = launched.length
  const overlapResponse = await post('project', overlap.id)
  assert.equal(overlapResponse.status, 200)
  const overlapBody = (await overlapResponse.json()) as { run: { source: string; status: string; reason?: string } }
  assert.equal(overlapBody.run.source, 'api')
  assert.equal(overlapBody.run.status, 'skipped')
  assert.equal(overlapBody.run.reason, '日程重叠')
  assert.equal(launched.length, launchesBeforeOverlap)

  const wrongProject = await post('other-project', periodic.id)
  assert.equal(wrongProject.status, 404)
  const wrongId = await post('project', 'unknown-schedule')
  assert.equal(wrongId.status, 404)
  const malformed = await post('project', 'bad..id')
  assert.equal(malformed.status, 400)
  const errorText = await wrongProject.text()
  assert.equal(errorText.includes(token), false)
  assert.equal(errorText.includes(fixture.directory), false)
  assert.equal(errorText.includes('at '), false)
  assert.equal((await service.view({ scopeId: 'scope', generation: 'generation' })).running, true)
})

test('automation HTTP API suspend/resume stops in-flight requests safely and restarts listener with the same token', async (context: TestContext): Promise<void> => {
  const fixture = await openHttpApiFixture(context)
  const { f, service, base, token } = fixture
  const auth = { authorization: `Bearer ${token}` }
  assert.equal((await fetch(`${base}/v1/health`, { headers: auth })).status, 200)
  const session = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Slow API', prompt: 'Prompt', every_seconds: 3600 })
  const waited = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  f.deliveryControl.wait = release.promise
  f.deliveryControl.waited = (): void => waited.resolve()
  const running = fetch(`${base}/v1/projects/project/schedules/${session.id}/run`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' })
  await quick(waited.promise)
  const suspending = service.suspend()
  await assert.rejects(quick(running), /fetch failed|aborted|socket|ECONNRESET|closed/i)
  await suspending
  release.resolve()
  await new Promise((resolve): void => {
    setTimeout(resolve, 20)
  })
  assert.equal(service.view({ scopeId: 'scope', generation: 'generation' }).running, false)
  await assert.rejects(fetch(`${base}/v1/health`, { headers: auth }))
  await service.suspend()
  const blocker = await occupySpecificPort(fixture.port)
  try {
    await assert.rejects(service.resume(), /无法监听 127\.0\.0\.1/)
    assert.equal(service.view({ scopeId: 'scope', generation: 'generation' }).running, false)
  } finally {
    await blocker.close()
  }
  await service.resume()
  assert.equal(service.view({ scopeId: 'scope', generation: 'generation' }).running, true)
  assert.equal((await fetch(`${base}/v1/health`, { headers: auth })).status, 200)
  await service.suspend()
  await service.suspend()
  await service.resume()
  await service.close()
  await assert.rejects(fetch(`${base}/v1/health`, { headers: auth }))
})

test('Profile controller lifecycle stops the automation API listener on disconnect/close and restarts it on resume', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-automation-api-lifecycle-'))
  const profileIdentity: LocalIdentity = { profileId: 'automation-api-lifecycle', deviceId: 'device' }
  initializeProfile(directory, profileIdentity)
  const controller = createProfileController({
    ...createBuiltinPlugins(),
    userData: directory,
    identity: profileIdentity,
    crypto: fakeCrypto(true),
    platform: 'darwin',
    stopRuntime: async (): Promise<void> => {},
    startRuntime: (): void => {},
    publish: (): void => {},
    allowFakeModel: true,
  })
  context.after(async (): Promise<void> => {
    await controller.shutdown().catch((): void => {})
    await rm(directory, { recursive: true, force: true })
  })
  const resources = await controller.use((value) => value)
  const port = await availablePort()
  const { trusted } = createTrustedRecorder(() => true)
  const saved = await saveAutomationApiGuarded(controller as never, trusted, apiInput(resources as never, { enabled: true, port }))
  assert.ok(saved.token)
  assert.equal(saved.view.running, true)
  const base = `http://127.0.0.1:${port}`
  const headers = { authorization: `Bearer ${saved.token}` }
  assert.equal((await fetch(`${base}/v1/health`, { headers })).status, 200)
  await controller.disconnect()
  await assert.rejects(fetch(`${base}/v1/health`, { headers }))
  await controller.resume()
  assert.equal((await fetch(`${base}/v1/health`, { headers })).status, 200)
  assert.equal((await controller.use((value) => value.automationApi.view(value.scope))).running, true)
  await controller.shutdown()
  await assert.rejects(fetch(`${base}/v1/health`, { headers }))
})

test('local IPC registers automation-api get/save through the guarded confirmation action and renderer scope validation', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-automation-api-ipc-'))
  const opened = await openInboxProfile(directory)
  context.after(async (): Promise<void> => {
    await opened.resources.automationApi.suspend().catch((): void => {})
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const port = await availablePort()
  const { trusted, requests } = createTrustedRecorder(() => true)
  const electron = createFakeIpcMain()
  const module = await loadMainIpcBundle('app/ipc/local-ipc.ts', {
    ipcMain: electron.ipcMain,
    dialog: { showOpenDialog: async (): Promise<{ canceled: boolean; filePaths: string[] }> => ({ canceled: true, filePaths: [] }) },
  })
  const window = createFakeWindow('file:///app/index.html')
  const controller = {
    builtin: opened.resources.builtin,
    onModelCatalogChange: (): (() => void) => () => {},
    use: async <T>(operation: (value: typeof opened.resources) => T | Promise<T>): Promise<T> => operation(opened.resources),
    recover: async () => opened.resources.snapshot(),
    activeScheduleCount: (): number => 0,
    resume: async (): Promise<void> => {},
    disconnect: async (): Promise<void> => {},
    verify: async (): Promise<void> => {},
    maintain: async (): Promise<void> => {},
    serial: async <T>(operation: () => Promise<T>): Promise<T> => operation(),
    shutdown: async (): Promise<void> => {},
  }
  const registerLocalIpc = module.registerLocalIpc as (
    controller: never,
    window: never,
    url: string,
    readStream: () => unknown,
    watchStream: () => () => void,
    trusted: ReturnType<typeof createTrustedRecorder>['trusted'],
    options: { allowFakeModel?: boolean },
  ) => () => Promise<void>
  const dispose = registerLocalIpc(
    controller as never,
    window.window as never,
    'file:///app/index.html',
    () => null,
    () => () => {},
    trusted,
    { allowFakeModel: true },
  )
  try {
    const getHandler = electron.handlers.get(localMethods.getAutomationApi.channel)
    const saveHandler = electron.handlers.get(localMethods.saveAutomationApi.channel)
    assert.ok(getHandler)
    assert.ok(saveHandler)
    const scope: LocalScopeInput = { ...opened.resources.scope }
    const initial = (await getHandler(window.event, scope)) as ReturnType<typeof opened.resources.automationApi.view>
    assert.equal(initial.enabled, false)
    assert.equal(initial.revision, 0)
    const saved = (await saveHandler(window.event, { ...scope, expectedRevision: 0, settings: { enabled: true, port, manageSchedules: false } })) as {
      view: ReturnType<typeof opened.resources.automationApi.view>
      token?: string
    }
    assert.equal(requests.length, 1)
    assert.equal(requests[0]!.kind, 'automation-api')
    assert.ok(saved.token)
    assert.equal(saved.view.running, true)
    assert.equal(saved.view.boundPort, port)
    assert.equal(((await getHandler(window.event, scope)) as { revision: number }).revision, 1)
    await assert.rejects(getHandler(window.event, { ...scope, generation: 'stale' }), /Profile scope or Runtime generation expired|已改变|本地操作未完成/)
  } finally {
    await dispose()
  }
})

test('automation HTTP API times out incomplete bodies with real 408 and closes body reads cleanly on suspend and close', async (context: TestContext): Promise<void> => {
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason)
  }
  process.on('unhandledRejection', onUnhandled)
  context.after((): void => {
    process.off('unhandledRejection', onUnhandled)
  })

  const timeoutFixture = await openHttpApiFixture(context, { requestTimeoutMs: 100 })
  const path = '/v1/projects/project/schedules/missing/run'
  const slow = startSlowBody(timeoutFixture.base, path, { authorization: `Bearer ${timeoutFixture.token}` })
  const outcome = await quick(slow.outcome)
  assert.equal(outcome.kind, 'response')
  if (outcome.kind !== 'response') return
  assert.equal(outcome.status, 408)
  expectSecurityHeaders(outcome.headers)
  assert.equal(outcome.headers.connection, 'close')
  const payload = JSON.parse(outcome.body) as { ok: boolean; error: { code: string; message: string } }
  assert.equal(payload.ok, false)
  assert.equal(payload.error.code, 'request_timeout')
  for (const secret of [timeoutFixture.token, timeoutFixture.directory, timeoutFixture.f.directory, '/v1/', ' at ']) {
    assert.equal(outcome.body.includes(secret), false, `408 body must not include ${secret}`)
  }
  slow.request.destroy()

  const closingFixture = await openHttpApiFixture(context, { requestTimeoutMs: 5000 })
  const suspendSlow = startSlowBody(closingFixture.base, path, { authorization: `Bearer ${closingFixture.token}` })
  await tick(30)
  await closingFixture.service.suspend()
  const suspended = await quick(suspendSlow.outcome)
  assert.equal(suspended.kind, 'closed')
  suspendSlow.request.destroy()
  assert.equal(closingFixture.service.view({ scopeId: 'scope', generation: 'generation' }).running, false)
  await closingFixture.service.resume()
  assert.equal(await (await fetch(`${closingFixture.base}/v1/health`, { headers: { authorization: `Bearer ${closingFixture.token}` } })).status, 200)

  const closeSlow = startSlowBody(closingFixture.base, path, { authorization: `Bearer ${closingFixture.token}` })
  await tick(30)
  await quick(closingFixture.service.close())
  const closed = await quick(closeSlow.outcome)
  assert.equal(closed.kind, 'closed')
  closeSlow.request.destroy()
  await tick(20)
  assert.deepEqual(unhandled, [])
})

test('automation HTTP API concurrent session runNow(api) delivers once, records api overlap in history and keeps schedule state', async (context: TestContext): Promise<void> => {
  const fixture = await openHttpApiFixture(context)
  const { f, base, token } = fixture
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  const schedule = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Concurrent API session', prompt: 'Concurrent prompt', every_seconds: 3600 })
  const before = f.task(schedule.id).record.scheduledAt
  const waited = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  f.deliveryControl.wait = release.promise
  f.deliveryControl.waited = (): void => waited.resolve()
  const post = (): Promise<Response> => fetch(`${base}/v1/projects/project/schedules/${schedule.id}/run`, { method: 'POST', headers: auth, body: '{}' })

  const firstPromise = post()
  await quick(waited.promise)
  const secondResponse = await quick(post())
  assert.equal(secondResponse.status, 200)
  const secondBody = (await secondResponse.json()) as { ok: boolean; run: { source: string; status: string; reason?: string } }
  assert.equal(secondBody.ok, true)
  assert.equal(secondBody.run.source, 'api')
  assert.equal(secondBody.run.status, 'skipped')
  assert.equal(secondBody.run.reason, '日程重叠')
  assert.equal(f.delivered.length, 0, 'overlap must not deliver before the first run completes')

  release.resolve()
  const firstResponse = await quick(firstPromise)
  assert.equal(firstResponse.status, 200)
  const firstBody = (await firstResponse.json()) as { ok: boolean; run: { source: string; status: string } }
  assert.equal(firstBody.ok, true)
  assert.equal(firstBody.run.source, 'api')
  assert.equal(firstBody.run.status, 'launched')
  assert.equal(f.delivered.length, 1, 'only one followup is delivered')

  const task = f.task(schedule.id)
  assert.equal(task.record.scheduledAt, before)
  assert.equal(task.status, 'active')
  assert.equal(task.runs.length, 2)
  assert.deepEqual(
    task.runs.map((run): string => run.source),
    ['api', 'api'],
  )
  assert.deepEqual(task.runs.map((run): string => run.status).sort(), ['launched', 'skipped'])
  const history = f.records().filter((record): boolean => record.scheduleId === schedule.id)
  assert.equal(history.length, 2)
  for (const record of history) {
    assert.equal(record.source, 'api')
    assert.equal(record.status, task.runs.find((run): boolean => run.runId === record.runId)?.status)
  }
  const persisted = JSON.parse(await readFile(join(f.directory, 'schedule-history.json'), 'utf8')) as {
    snapshot: { state: { records: { runId: string; scheduleId: string; source: string; status: string }[] } }
  }
  const persistedRecords = persisted.snapshot.state.records.filter((record): boolean => record.scheduleId === schedule.id)
  assert.equal(persistedRecords.length, 2)
  for (const record of persistedRecords) {
    assert.equal(record.source, 'api')
    assert.equal(record.status, task.runs.find((run): boolean => run.runId === record.runId)?.status)
  }

  f.deliveryControl.wait = undefined
  f.deliveryControl.waited = undefined
  const thirdResponse = await quick(post())
  assert.equal(thirdResponse.status, 200)
  const thirdBody = (await thirdResponse.json()) as { run: { source: string; status: string } }
  assert.equal(thirdBody.run.source, 'api')
  assert.equal(thirdBody.run.status, 'launched', 'reservation must release after the first run settles')
  assert.equal(f.delivered.length, 2)
})

test('automation HTTP API failed session and new-session runs return failed api-sourced runs and history', async (context: TestContext): Promise<void> => {
  const fixture = await openHttpApiFixture(context)
  const { f, base, token, directory } = fixture
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  const post = async (id: string): Promise<{ status: number; text: string }> => {
    const response = await fetch(`${base}/v1/projects/project/schedules/${id}/run`, { method: 'POST', headers: auth, body: '{}' })
    return { status: response.status, text: await response.text() }
  }
  const session = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'API failed session', prompt: 'Failed prompt', every_seconds: 3600 })
  f.deliveryControl.fail = 'followup'
  const failedSession = await post(session.id)
  assert.equal(failedSession.status, 200, failedSession.text)
  const sessionPayload = JSON.parse(failedSession.text) as { ok: boolean; run: { source: string; status: string; reason?: string; sessionId?: string } }
  assert.equal(sessionPayload.ok, true)
  assert.equal(sessionPayload.run.source, 'api')
  assert.equal(sessionPayload.run.status, 'failed')
  assert.equal(sessionPayload.run.reason, '投递失败')
  assert.equal(sessionPayload.run.sessionId, 'session-1')
  const sessionTask = f.task(session.id)
  assert.equal(sessionTask.runs[0]!.source, 'api')
  assert.equal(sessionTask.runs[0]!.status, 'failed')
  const sessionHistory = f.records().find((record): boolean => record.scheduleId === session.id)
  assert.equal(sessionHistory?.source, 'api')
  assert.equal(sessionHistory?.status, 'failed')
  f.deliveryControl.fail = undefined

  f.doubles.preflight = async (): Promise<{ ok: false; reason: string; detail: string }> => ({ ok: false, reason: '模型路由已变化', detail: '端点变化' })
  const newSession = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'API failed new session', prompt: 'Failed prompt', every_seconds: 3600 })
  const failedNewSession = await post(newSession.id)
  assert.equal(failedNewSession.status, 200, failedNewSession.text)
  const newSessionPayload = JSON.parse(failedNewSession.text) as { ok: boolean; run: { source: string; status: string; reason?: string } }
  assert.equal(newSessionPayload.ok, true)
  assert.equal(newSessionPayload.run.source, 'api')
  assert.equal(newSessionPayload.run.status, 'failed')
  assert.equal(newSessionPayload.run.reason, '模型路由已变化')
  const newSessionTask = f.task(newSession.id)
  assert.equal(newSessionTask.status, 'inactive')
  assert.equal(newSessionTask.runs[0]!.source, 'api')
  assert.equal(newSessionTask.runs[0]!.status, 'failed')
  const newSessionHistory = f.records().find((record): boolean => record.scheduleId === newSession.id)
  assert.equal(newSessionHistory?.source, 'api')
  assert.equal(newSessionHistory?.status, 'failed')
  for (const text of [failedSession.text, failedNewSession.text]) {
    for (const secret of [token, directory, f.directory, ' at ']) assert.equal(text.includes(secret), false)
  }
})

test('automation HTTP API rejects archived and unavailable session targets with 409 schedule_unavailable while healthy sessions still run', async (context: TestContext): Promise<void> => {
  const fixture = await openHostHttpApiFixture(context)
  const { f, base, token, directory } = fixture
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  const post = async (id: string): Promise<{ status: number; text: string }> => {
    const response = await fetch(`${base}/v1/projects/${f.project.id}/schedules/${id}/run`, { method: 'POST', headers: auth, body: '{}' })
    return { status: response.status, text: await response.text() }
  }
  const bound = async (title: string) => {
    const session = await createSession(f.resources, { ...f.resources.scope, projectId: f.project.id })
    const schedule = await f.schedules.createSession({ projectId: f.project.id, sessionId: session.id }, { title, prompt: `${title} prompt`, every_seconds: 3600 })
    return { session, schedule }
  }
  const archived = await bound('Archived session')
  await listSessions(f.resources, f.resources.scope)
  const prepared = { selection: f.model, route: f.resources.models.resolve(f.model).model, binding: f.route(), chatDocument: null }
  const created = await f.controller.create(f.project.id, { mode: 'real', model: f.model, prompt: 'Healthy session' }, undefined, undefined, undefined, prepared)
  const healthySession = f.resources.conversations.find(created.taskId)!
  const healthySchedule = await f.schedules.createSession(
    { projectId: f.project.id, sessionId: healthySession.id },
    { title: 'Healthy session', prompt: 'Healthy session prompt', every_seconds: 3600 },
  )
  await f.resources.conversations.editCatalog((catalog) => ({
    ...catalog,
    entries: catalog.entries.map((entry) => (entry.id === archived.session.id ? { ...entry, archived: true } : entry)),
  }))
  const archivedResponse = await post(archived.schedule.id)
  assert.equal(archivedResponse.status, 409, archivedResponse.text)
  const archivedPayload = JSON.parse(archivedResponse.text) as { ok: boolean; error: { code: string; message: string } }
  assert.equal(archivedPayload.ok, false)
  assert.equal(archivedPayload.error.code, 'schedule_unavailable')
  for (const secret of [token, directory, f.directory, ' at ']) assert.equal(archivedResponse.text.includes(secret), false)

  const healthyResponse = await post(healthySchedule.id)
  assert.equal(healthyResponse.status, 200, healthyResponse.text)
  const healthyPayload = JSON.parse(healthyResponse.text) as { ok: boolean; run: { source: string; status: string } }
  assert.equal(healthyPayload.ok, true)
  assert.equal(healthyPayload.run.source, 'api')
  assert.equal(healthyPayload.run.status, 'launched')

  const missing = await bound('Missing session')
  await f.resources.scheduleStore.commit(
    f.resources.scheduleStore.revision(),
    (): void => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((row) => (row.record.id === missing.schedule.id ? { ...row, target: { kind: 'session' as const, sessionId: 'deleted-session' } } : row)),
    }),
  )
  const missingResponse = await post(missing.schedule.id)
  assert.equal(missingResponse.status, 409, missingResponse.text)
  const missingPayload = JSON.parse(missingResponse.text) as { ok: boolean; error: { code: string; message: string } }
  assert.equal(missingPayload.ok, false)
  assert.equal(missingPayload.error.code, 'schedule_unavailable')
  for (const secret of [token, directory, f.directory, ' at ']) assert.equal(missingResponse.text.includes(secret), false)
})

test('automation HTTP API accepts empty Content-Type and case-insensitive Bearer, rejects malformed auth, enforces 16 KiB boundary, keeps security headers and avoids logging secrets', async (context: TestContext): Promise<void> => {
  const logs: string[] = []
  const recordLog = (...args: unknown[]): void => {
    logs.push(args.map((arg): string => (typeof arg === 'string' ? arg : String(arg))).join(' '))
  }
  for (const method of ['log', 'info', 'error'] as const) context.mock.method(console, method, recordLog)
  const fixture = await openHttpApiFixture(context)
  const { f, base, token, directory } = fixture
  const auth = { authorization: `Bearer ${token}` }
  const schedule = await f.schedules.create({ projectId: 'project', target: scheduleNewSessionTarget }, { title: 'API protocol', prompt: 'Protocol prompt', every_seconds: 3600 })
  const runPath = `/v1/projects/project/schedules/${schedule.id}/run`

  const emptyType = await rawHttp(base, runPath, { headers: { ...auth, 'content-type': '' }, body: '{}' })
  assert.equal(emptyType.status, 200, emptyType.body)
  expectSecurityHeaders(emptyType.headers)
  assert.equal((JSON.parse(emptyType.body) as { run: { source: string } }).run.source, 'api')
  const caseType = await rawHttp(base, runPath, { headers: { ...auth, 'content-type': 'APPLICATION/JSON; charset=utf-8' }, body: '{}' })
  assert.equal(caseType.status, 200, caseType.body)
  expectSecurityHeaders(caseType.headers)
  const wrongType = await rawHttp(base, runPath, { headers: { ...auth, 'content-type': 'text/plain' }, body: '{}' })
  assert.equal(wrongType.status, 415)
  expectSecurityHeaders(wrongType.headers)

  for (const authorization of [`bearer ${token}`, `BEARER ${token}`, `BeArEr ${token}`]) {
    const response = await rawHttp(base, '/v1/health', { method: 'GET', headers: { authorization } })
    assert.equal(response.status, 200, authorization)
    expectSecurityHeaders(response.headers)
  }
  const rejectedAuth: Record<string, string>[] = [
    {},
    { authorization: '' },
    { authorization: 'Bearer' },
    { authorization: 'Bearer ' },
    { authorization: 'Bearer\t' },
    { authorization: 'Bearer  two' },
    { authorization: `Bearer ${token} extra` },
    { authorization: `Bearer ${token}, Bearer ${token}` },
    { authorization: `Bearer${token}` },
    { authorization: `Basic ${token}` },
  ]
  for (const headers of rejectedAuth) {
    const response = await rawHttp(base, '/v1/health', { method: 'GET', headers })
    assert.equal(response.status, 401, JSON.stringify(headers))
    expectSecurityHeaders(response.headers)
    assert.equal(response.headers['www-authenticate'], 'Bearer')
    assert.equal(response.body.includes(token), false)
    assert.equal(response.body.includes(directory), false)
  }

  const bodyAt = (size: number): string => {
    const prefix = '{"x":"'
    const suffix = '"}'
    return `${prefix}${'a'.repeat(size - prefix.length - suffix.length)}${suffix}`
  }
  const limitBody = bodyAt(AUTOMATION_API_BODY_LIMIT)
  assert.equal(Buffer.byteLength(limitBody), AUTOMATION_API_BODY_LIMIT)
  const atLimit = await rawHttp(base, runPath, { headers: { ...auth, 'content-type': 'application/json' }, body: limitBody })
  assert.equal(atLimit.status, 400, atLimit.body)
  expectSecurityHeaders(atLimit.headers)
  assert.equal((JSON.parse(atLimit.body) as { error: { code: string } }).error.code, 'invalid_request')
  const overLimit = await rawHttp(base, runPath, { headers: { ...auth, 'content-type': 'application/json' }, body: bodyAt(AUTOMATION_API_BODY_LIMIT + 1) })
  assert.equal(overLimit.status, 413, overLimit.body)
  expectSecurityHeaders(overLimit.headers)
  assert.equal((JSON.parse(overLimit.body) as { error: { code: string } }).error.code, 'payload_too_large')
  const marker = 'SECRET_BODY_MARKER_2026'
  const invalidBody = await rawHttp(base, runPath, { headers: { ...auth, 'content-type': 'application/json' }, body: `{"x":"${marker}"}` })
  assert.equal(invalidBody.status, 400)
  expectSecurityHeaders(invalidBody.headers)
  assert.equal(invalidBody.body.includes(marker), false)
  const missing = await rawHttp(base, `/v1/projects/project/schedules/missing/run`, { headers: { ...auth, 'content-type': 'application/json' }, body: '{}' })
  assert.equal(missing.status, 404)
  expectSecurityHeaders(missing.headers)
  const origin = await rawHttp(base, '/v1/health', { method: 'GET', headers: { ...auth, origin: 'http://evil.example' } })
  assert.equal(origin.status, 403)
  expectSecurityHeaders(origin.headers)
  assert.equal(origin.body.includes(token), false)
  for (const response of [wrongType, atLimit, overLimit, invalidBody, missing, origin]) {
    assert.equal(response.body.includes(token), false)
    assert.equal(response.body.includes(directory), false)
    assert.equal(response.body.includes(f.directory), false)
    assert.equal(response.body.includes(' at '), false)
  }
  assert.equal(
    logs.some((entry): boolean => entry.includes(token) || entry.includes(directory) || entry.includes(marker)),
    false,
  )
})

test('automation HTTP API keeps rate window across unchanged saves and resets counters after token rotation', async (context: TestContext): Promise<void> => {
  let now = 1_000_000
  const fixture = await openHttpApiFixture(context, { now: (): number => now })
  const { service, base, port, token, directory } = fixture
  const health = (value: string): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> =>
    rawHttp(base, '/v1/health', { method: 'GET', headers: { authorization: `Bearer ${value}` } })
  for (let index = 0; index < AUTOMATION_API_RATE_LIMIT; index++) {
    assert.equal((await health(token)).status, 200)
  }
  const limited = await health(token)
  assert.equal(limited.status, 429)
  expectSecurityHeaders(limited.headers)
  assert.equal(limited.headers['retry-after'], '60')
  assert.equal((JSON.parse(limited.body) as { error: { code: string } }).error.code, 'rate_limited')
  assert.equal(limited.body.includes(token), false)
  assert.equal(limited.body.includes(directory), false)

  const same = await service.save({ scopeId: 'scope', generation: 'generation', expectedRevision: storageRevision(service), settings: { enabled: true, port, manageSchedules: false } })
  assert.equal(same.token, undefined)
  assert.equal(same.view.enabled, true)
  assert.equal(same.view.running, true)
  assert.equal(same.view.boundPort, port)
  assert.equal((await health(token)).status, 429, 'unchanged save must not reset the rate window')

  const rotated = await service.save({
    scopeId: 'scope',
    generation: 'generation',
    expectedRevision: same.view.revision,
    settings: { enabled: true, port, manageSchedules: false },
    rotateToken: true,
  })
  assert.ok(rotated.token && rotated.token !== token)
  const oldAfterRotate = await health(token)
  assert.equal(oldAfterRotate.status, 401)
  expectSecurityHeaders(oldAfterRotate.headers)
  for (let index = 0; index < AUTOMATION_API_RATE_LIMIT; index++) {
    assert.equal((await health(rotated.token!)).status, 200)
  }
  const newLimited = await health(rotated.token!)
  assert.equal(newLimited.status, 429)
  now += AUTOMATION_API_RATE_WINDOW_MS
  assert.equal((await health(rotated.token!)).status, 200)
})

test('Profile recover rotates scope and generation so stale local IPC cannot read or write automation API settings', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-automation-api-recover-ipc-'))
  const profileIdentity: LocalIdentity = { profileId: 'automation-api-recover-ipc', deviceId: 'device' }
  initializeProfile(directory, profileIdentity)
  const controller = createProfileController({
    ...createBuiltinPlugins(),
    userData: directory,
    identity: profileIdentity,
    crypto: fakeCrypto(true),
    platform: 'darwin',
    stopRuntime: async (): Promise<void> => {},
    startRuntime: (): void => {},
    publish: (): void => {},
    allowFakeModel: true,
  })
  context.after(async (): Promise<void> => {
    await controller.shutdown().catch((): void => {})
    await rm(directory, { recursive: true, force: true })
  })
  const electron = createFakeIpcMain()
  const module = await loadMainIpcBundle('app/ipc/local-ipc.ts', {
    ipcMain: electron.ipcMain,
    dialog: { showOpenDialog: async (): Promise<{ canceled: boolean; filePaths: string[] }> => ({ canceled: true, filePaths: [] }) },
  })
  const window = createFakeWindow('file:///app/index.html')
  const { trusted, requests } = createTrustedRecorder(() => true)
  const registerLocalIpc = module.registerLocalIpc as (
    controller: never,
    window: never,
    url: string,
    readStream: () => unknown,
    watchStream: () => () => void,
    trusted: ReturnType<typeof createTrustedRecorder>['trusted'],
    options: { allowFakeModel?: boolean },
  ) => () => Promise<void>
  const dispose = registerLocalIpc(
    controller as never,
    window.window as never,
    'file:///app/index.html',
    () => null,
    () => () => {},
    trusted,
    { allowFakeModel: true },
  )
  try {
    const resources = await controller.use((value) => value)
    const oldScope: LocalScopeInput = { ...resources.scope }
    const port = await availablePort()
    const getHandler = electron.handlers.get(localMethods.getAutomationApi.channel)
    const saveHandler = electron.handlers.get(localMethods.saveAutomationApi.channel)
    assert.ok(getHandler)
    assert.ok(saveHandler)
    const saved = (await saveHandler(window.event, { ...oldScope, expectedRevision: 0, settings: { enabled: true, port, manageSchedules: false } })) as {
      view: ReturnType<typeof resources.automationApi.view>
      token?: string
    }
    assert.ok(saved.token)
    assert.equal(saved.view.running, true)
    assert.equal(requests.length, 1)
    const revision = saved.view.revision

    await controller.recover({ ...oldScope })
    const newScope: LocalScopeInput = { ...resources.scope }
    assert.notEqual(newScope.scopeId, oldScope.scopeId)
    assert.notEqual(newScope.generation, oldScope.generation)
    await assert.rejects(getHandler(window.event, oldScope), /Profile scope or Runtime generation expired|已改变|本地操作未完成/)
    await assert.rejects(
      saveHandler(window.event, { ...oldScope, expectedRevision: revision, settings: { enabled: false, port, manageSchedules: false } }),
      /Profile scope or Runtime generation expired|已改变|本地操作未完成/,
    )
    assert.equal(requests.length, 1, 'stale scope save must fail before confirmation')
    const after = (await getHandler(window.event, newScope)) as ReturnType<typeof resources.automationApi.view>
    assert.equal(after.enabled, true)
    assert.equal(after.port, port)
    assert.equal(after.revision, revision)
    assert.equal(after.running, true)
    assert.equal(after.boundPort, port)
    assert.equal(after.tokenConfigured, true)
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${saved.token}` } })).status, 200)
    await assert.rejects(getHandler(window.event, { ...newScope, generation: oldScope.generation }), /Profile scope or Runtime generation expired|已改变|本地操作未完成/)
  } finally {
    await dispose()
  }
})

test('automation API manageSchedules is opt-in, gates management routes and immediately revokes access when disabled', async (context: TestContext): Promise<void> => {
  const fixture = await openHostHttpApiFixture(context)
  const { f, service, base, token, port } = fixture
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  const collection = `${base}/v1/projects/${f.project.id}/schedules`
  const collectionPath = `/v1/projects/${f.project.id}/schedules`
  const task = (id: string) => f.schedules.list({ projectId: f.project.id }).tasks.find((row) => row.record.id === id)!
  const session = await createRealApiSession(f)

  const disabledList = await fetch(collection, { headers: auth })
  assert.equal(disabledList.status, 403)
  assert.equal(((await disabledList.json()) as { error: { code: string } }).error.code, 'manage_schedules_disabled')
  const disabledCreate = await fetch(collection, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ title: 'Blocked', prompt: 'Prompt', every_seconds: 3600, target: { kind: 'session', sessionId: session.id } }),
  })
  assert.equal(disabledCreate.status, 403)
  assert.equal(f.schedules.list({ projectId: f.project.id }).tasks.length, 0)

  const switched = await service.save({
    scopeId: 'scope',
    generation: 'generation',
    expectedRevision: storageRevision(service),
    settings: { enabled: true, port, manageSchedules: true },
  })
  assert.equal(switched.view.manageSchedules, true)
  assert.equal(switched.view.running, true)
  assert.equal(switched.token, undefined)

  const sessionCreate = await fetch(collection, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ title: 'API managed session', prompt: 'secret session prompt', every_seconds: 3600, target: { kind: 'session', sessionId: session.id } }),
  })
  const sessionText = await sessionCreate.text()
  assert.equal(sessionCreate.status, 201, sessionText)
  const sessionBody = JSON.parse(sessionText) as { ok: boolean; schedule: { id: string; target: { kind: string; sessionId: string }; record: Record<string, unknown> } }
  assert.equal(sessionBody.ok, true)
  assert.equal(sessionBody.schedule.target.kind, 'session')
  assert.equal(sessionBody.schedule.target.sessionId, session.id)
  assert.equal(JSON.stringify(sessionBody).includes('secret session prompt'), false, 'schedule summaries omit prompt content')

  const newSessionCreate = await fetch(collection, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({
      title: 'API managed new session',
      prompt: 'secret new session prompt',
      rrule: { expression: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', time_zone: 'UTC', start_at: '2026-01-01T00:00:00Z' },
      policy: { maxRuns: 5 },
      target: { kind: 'new-session', model: f.model },
    }),
  })
  const newSessionText = await newSessionCreate.text()
  assert.equal(newSessionCreate.status, 201, newSessionText)
  const newSessionBody = JSON.parse(newSessionText) as {
    schedule: { id: string; target: { kind: string; model: { provider: string; model: string } }; record: { kind: string }; policy?: { maxRuns?: number } }
  }
  assert.equal(newSessionBody.schedule.target.kind, 'new-session')
  assert.deepEqual(newSessionBody.schedule.target.model, f.model)
  assert.equal(newSessionBody.schedule.record.kind, 'rrule')
  assert.equal(newSessionBody.schedule.policy?.maxRuns, 5)

  const command = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only' } },
    { title: 'Hidden command', prompt: 'echo secret command', every_seconds: 3600 },
  )
  const listed = await fetch(collection, { headers: auth })
  const listedText = await listed.text()
  assert.equal(listed.status, 200, listedText)
  const listedBody = JSON.parse(listedText) as { ok: boolean; schedules: { id: string }[]; unreadCount: number }
  assert.equal(listedBody.ok, true)
  assert.deepEqual(listedBody.schedules.map((row) => row.id).sort(), [sessionBody.schedule.id, newSessionBody.schedule.id].sort())
  assert.equal(listedText.includes(command.id), false)
  assert.equal(listedText.includes('secret command'), false)
  assert.equal(listedText.includes('secret session prompt'), false)
  assert.equal(typeof listedBody.unreadCount, 'number')

  for (const [method, path, body] of [
    ['PATCH', `${collection}/${command.id}`, JSON.stringify({ title: 'Nope' })],
    ['POST', `${collection}/${command.id}/pause`, '{}'],
    ['POST', `${collection}/${command.id}/resume`, '{}'],
    ['DELETE', `${collection}/${command.id}`, undefined],
  ] as const) {
    const response = await fetch(path, { method, headers: auth, ...(body ? { body } : {}) })
    assert.equal(response.status, 403, `${method} ${path}`)
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, 'schedule_target_forbidden')
  }

  const patched = await fetch(`${collection}/${sessionBody.schedule.id}`, {
    method: 'PATCH',
    headers: auth,
    body: JSON.stringify({ title: 'Renamed session schedule', prompt: 'updated prompt', every_seconds: 7200 }),
  })
  const patchedText = await patched.text()
  assert.equal(patched.status, 200, patchedText)
  const patchedBody = JSON.parse(patchedText) as { ok: boolean; schedule: { id: string; title: string; record: { kind: string; everySeconds?: number }; target: { kind: string } } }
  assert.equal(patchedBody.schedule.title, 'Renamed session schedule')
  assert.equal(patchedBody.schedule.record.kind, 'every')
  assert.equal(patchedBody.schedule.record.everySeconds, 7200)
  assert.equal(patchedBody.schedule.target.kind, 'session')
  assert.equal(task(sessionBody.schedule.id).record.prompt, 'updated prompt')
  assert.equal(patchedText.includes('updated prompt'), false)

  const wrongActionGet = await fetch(`${collection}/${sessionBody.schedule.id}/pause`, { headers: auth })
  assert.equal(wrongActionGet.status, 405)
  assert.equal(wrongActionGet.headers.get('allow'), 'POST')
  const wrongActionDelete = await fetch(`${collection}/${sessionBody.schedule.id}/resume`, { method: 'DELETE', headers: auth })
  assert.equal(wrongActionDelete.status, 405)
  assert.equal(wrongActionDelete.headers.get('allow'), 'POST')
  const paused = await fetch(`${collection}/${sessionBody.schedule.id}/pause`, { method: 'POST', headers: auth, body: '{}' })
  const pausedText = await paused.text()
  assert.equal(paused.status, 200, pausedText)
  assert.equal((JSON.parse(pausedText) as { schedule: { status: string } }).schedule.status, 'inactive')
  assert.equal(task(sessionBody.schedule.id).status, 'inactive')
  const pauseAgain = await fetch(`${collection}/${sessionBody.schedule.id}/pause`, { method: 'POST', headers: auth, body: '{}' })
  assert.equal(pauseAgain.status, 409)
  const resumed = await fetch(`${collection}/${sessionBody.schedule.id}/resume`, { method: 'POST', headers: auth, body: '{}' })
  const resumedText = await resumed.text()
  assert.equal(resumed.status, 200, resumedText)
  assert.equal((JSON.parse(resumedText) as { schedule: { status: string } }).schedule.status, 'active')
  const resumeAgain = await fetch(`${collection}/${sessionBody.schedule.id}/resume`, { method: 'POST', headers: auth, body: '{}' })
  assert.equal(resumeAgain.status, 409)

  const once = await f.schedules.createSession({ projectId: f.project.id, sessionId: session.id }, { title: 'Once API', prompt: 'Once', after_seconds: 3600 })
  const pauseOnce = await fetch(`${collection}/${once.id}/pause`, { method: 'POST', headers: auth, body: '{}' })
  assert.equal(pauseOnce.status, 409)
  assert.equal(((await pauseOnce.json()) as { error: { code: string } }).error.code, 'schedule_not_recurring')

  const pausedNewSession = await fetch(`${collection}/${newSessionBody.schedule.id}/pause`, { method: 'POST', headers: auth, body: '{}' })
  assert.equal(pausedNewSession.status, 200)
  assert.equal(task(newSessionBody.schedule.id).status, 'inactive')
  const resumedNewSession = await fetch(`${collection}/${newSessionBody.schedule.id}/resume`, { method: 'POST', headers: auth, body: '{}' })
  const resumedNewSessionText = await resumedNewSession.text()
  assert.equal(resumedNewSession.status, 200, resumedNewSessionText)
  assert.equal(task(newSessionBody.schedule.id).status, 'active')
  assert.equal(task(newSessionBody.schedule.id).target.kind, 'new-session')

  const deleted = await fetch(`${collection}/${once.id}`, { method: 'DELETE', headers: auth })
  const deletedText = await deleted.text()
  assert.equal(deleted.status, 200, deletedText)
  assert.equal((JSON.parse(deletedText) as { ok: boolean; deleted: boolean }).deleted, true)
  assert.equal((await fetch(`${collection}/${once.id}`, { method: 'DELETE', headers: auth })).status, 404)

  await f.resources.scheduleStore.commit(
    f.resources.scheduleStore.revision(),
    (): void => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((row) => (row.record.id === newSessionBody.schedule.id ? { ...row, groupId: 'group-api' } : row)),
    }),
  )
  const groupFiltered = await fetch(collection, { headers: auth })
  const groupFilteredBody = (await groupFiltered.json()) as { schedules: { id: string }[] }
  assert.equal(groupFiltered.status, 200)
  assert.equal(
    groupFilteredBody.schedules.some((row) => row.id === newSessionBody.schedule.id),
    false,
  )
  await f.resources.scheduleStore.commit(
    f.resources.scheduleStore.revision(),
    (): void => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((row) => {
        if (row.record.id !== newSessionBody.schedule.id) return row
        const { groupId: _groupId, ...rest } = row
        return rest
      }),
    }),
  )
  const disabledAgain = await service.save({
    scopeId: 'scope',
    generation: 'generation',
    expectedRevision: storageRevision(service),
    settings: { enabled: true, port, manageSchedules: false },
  })
  assert.equal(disabledAgain.view.manageSchedules, false)
  assert.equal(disabledAgain.view.running, true)
  const revoked = await fetch(collection, { headers: auth })
  assert.equal(revoked.status, 403)
  assert.equal(((await revoked.json()) as { error: { code: string } }).error.code, 'manage_schedules_disabled')
  const disabledWrongMethod = await fetch(`${collection}/${sessionBody.schedule.id}/pause`, { headers: auth })
  assert.equal(disabledWrongMethod.status, 405)
  assert.equal(disabledWrongMethod.headers.get('allow'), 'POST')
  const runStillWorks = await fetch(`${base}/v1/projects/${f.project.id}/schedules/${sessionBody.schedule.id}/run`, { method: 'POST', headers: auth, body: '{}' })
  assert.equal(runStillWorks.status, 200, await runStillWorks.text())

  const oversized = await rawHttp(base, collectionPath, { headers: { ...auth, 'content-type': 'application/json' }, body: 'x'.repeat(AUTOMATION_API_BODY_LIMIT + 1) })
  assert.equal(oversized.status, 403, 'manage gate rejects before reading a body')
})

test('manageSchedules revocation rejects a queued management request before it commits', async (context: TestContext): Promise<void> => {
  const fixture = await openHostHttpApiFixture(context)
  const { f, service, base, token, port } = fixture
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  await service.save({
    scopeId: 'scope',
    generation: 'generation',
    expectedRevision: storageRevision(service),
    settings: { enabled: true, port, manageSchedules: true },
  })
  const scheduleStore = f.resources.scheduleStore
  const originalCommit = scheduleStore.commit.bind(scheduleStore)
  let releaseHold!: () => void
  let heldResolve!: () => void
  const held = new Promise<void>((resolve) => {
    heldResolve = resolve
  })
  let hold = true
  scheduleStore.commit = ((...args: Parameters<typeof originalCommit>) => {
    if (!hold) return originalCommit(...args)
    hold = false
    heldResolve()
    return new Promise<void>((resolve) => {
      releaseHold = resolve
    }).then(() => originalCommit(...args))
  }) as typeof scheduleStore.commit
  const holding = f.schedules.create({ projectId: f.project.id, target: { kind: 'new-session', model: f.model, route: f.route() } }, { title: 'Holding', prompt: 'Hold prompt', every_seconds: 3600 })
  await held
  const schedules = f.resources.schedules!
  const originalCreate = schedules.create
  let enteredResolve!: () => void
  const entered = new Promise<void>((resolve) => {
    enteredResolve = resolve
  })
  schedules.create = ((...args: Parameters<typeof originalCreate>) => {
    enteredResolve()
    return originalCreate(...args)
  }) as typeof schedules.create
  const request = fetch(`${base}/v1/projects/${f.project.id}/schedules`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ title: 'Queued', prompt: 'Queued prompt', every_seconds: 3600, target: { kind: 'new-session', model: f.model } }),
  })
  await entered
  await service.save({
    scopeId: 'scope',
    generation: 'generation',
    expectedRevision: storageRevision(service),
    settings: { enabled: true, port, manageSchedules: false },
  })
  releaseHold()
  const response = await request
  const body = await response.text()
  assert.equal(response.status, 403, body)
  assert.equal((JSON.parse(body) as { error: { code: string } }).error.code, 'manage_schedules_disabled')
  await holding
  schedules.create = originalCreate
  scheduleStore.commit = originalCommit
  assert.deepEqual(
    f.schedules.list({ projectId: f.project.id }).tasks.map((row) => row.record.title),
    ['Holding'],
  )
})

test('automation HTTP API management validates bodies, maps conflicts and sanitizes failures', async (context: TestContext): Promise<void> => {
  const fixture = await openHostHttpApiFixture(context)
  const { f, service, base, token, port, directory } = fixture
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  await service.save({
    scopeId: 'scope',
    generation: 'generation',
    expectedRevision: storageRevision(service),
    settings: { enabled: true, port, manageSchedules: true },
  })
  const collectionPath = `/v1/projects/${f.project.id}/schedules`
  const session = await createRealApiSession(f)
  const blankSession = await createSession(f.resources, { ...f.resources.scope, projectId: f.project.id })
  const nonReal = await rawHttp(base, collectionPath, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ title: 'Non-real target', prompt: 'Prompt', every_seconds: 3600, target: { kind: 'session', sessionId: blankSession.id } }),
  })
  assert.equal(nonReal.status, 409, nonReal.body)
  assert.equal((JSON.parse(nonReal.body) as { error: { code: string } }).error.code, 'schedule_unavailable')
  const marker = 'SECRET_MARKER_PROMPT_2026'
  const invalid = await rawHttp(base, collectionPath, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ title: 'Invalid', prompt: marker, every_seconds: 60, after_seconds: 60, target: { kind: 'session', sessionId: session.id } }),
  })
  assert.equal(invalid.status, 400)
  assert.equal(invalid.body.includes(marker), false)
  assert.equal(invalid.body.includes(token), false)
  assert.equal(invalid.body.includes(directory), false)
  const wrongType = await rawHttp(base, collectionPath, { method: 'POST', headers: { ...auth, 'content-type': 'text/plain' }, body: '{}' })
  assert.equal(wrongType.status, 415)
  const oversized = await rawHttp(base, collectionPath, { method: 'POST', headers: auth, body: 'x'.repeat(AUTOMATION_API_BODY_LIMIT + 1) })
  assert.equal(oversized.status, 413)
  const invalidId = await rawHttp(base, `/v1/projects/bad..id/schedules`, { method: 'GET', headers: auth })
  assert.equal(invalidId.status, 400)
  const missingProject = await rawHttp(base, `/v1/projects/missing/schedules`, { method: 'GET', headers: auth })
  assert.equal(missingProject.status, 404)
  assert.equal(missingProject.body.includes(token), false)
  const wrongCollectionMethod = await rawHttp(base, collectionPath, { method: 'PUT', headers: auth, body: '{}' })
  assert.equal(wrongCollectionMethod.status, 405)
  const wrongItemMethod = await rawHttp(base, `${collectionPath}/missing`, { method: 'POST', headers: auth, body: '{}' })
  assert.equal(wrongItemMethod.status, 405)

  const created = await rawHttp(base, collectionPath, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ title: 'Expiring API', prompt: 'Prompt', every_seconds: 3600, target: { kind: 'session', sessionId: session.id } }),
  })
  assert.equal(created.status, 201, created.body)
  const createdId = (JSON.parse(created.body) as { schedule: { id: string } }).schedule.id
  const patchTooMany = await rawHttp(base, `${collectionPath}/${createdId}`, {
    method: 'PATCH',
    headers: auth,
    body: JSON.stringify({ every_seconds: 120, daily: { time: '09:00:00', time_zone: 'UTC' } }),
  })
  assert.equal(patchTooMany.status, 400)
  const patchEmpty = await rawHttp(base, `${collectionPath}/${createdId}`, { method: 'PATCH', headers: auth, body: '{}' })
  assert.equal(patchEmpty.status, 400)
  const patchMissing = await rawHttp(base, `${collectionPath}/missing`, { method: 'PATCH', headers: auth, body: JSON.stringify({ title: 'Nope' }) })
  assert.equal(patchMissing.status, 404)
  const patchConflict = await rawHttp(base, `${collectionPath}/${createdId}`, {
    method: 'PATCH',
    headers: auth,
    body: JSON.stringify({ change: { kind: 'every', every_seconds: 60 }, every_seconds: 120 }),
  })
  assert.equal(patchConflict.status, 400)

  const paused = await rawHttp(base, `${collectionPath}/${createdId}/pause`, { method: 'POST', headers: auth, body: '{}' })
  assert.equal(paused.status, 200)
  await f.resources.scheduleStore.commit(
    f.resources.scheduleStore.revision(),
    (): void => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((row) => (row.record.id === createdId ? { ...row, policy: { expiresAt: '2025-01-01T00:00:00.000Z' } } : row)),
    }),
  )
  const expired = await rawHttp(base, `${collectionPath}/${createdId}/resume`, { method: 'POST', headers: auth, body: '{}' })
  assert.equal(expired.status, 409)
  assert.equal((JSON.parse(expired.body) as { error: { code: string } }).error.code, 'schedule_expired')
  await f.resources.scheduleStore.commit(
    f.resources.scheduleStore.revision(),
    (): void => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((row) => (row.record.id === createdId ? { ...row, policy: { maxRuns: 1 }, completedRuns: 1 } : row)),
    }),
  )
  const maxed = await rawHttp(base, `${collectionPath}/${createdId}/resume`, { method: 'POST', headers: auth, body: '{}' })
  assert.equal(maxed.status, 409)
  assert.equal((JSON.parse(maxed.body) as { error: { code: string } }).error.code, 'schedule_max_runs')

  await f.resources.scheduleStore.commit(
    f.resources.scheduleStore.revision(),
    (): void => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((row) => (row.record.id === createdId ? { ...row, groupId: 'group-api' } : row)),
    }),
  )
  const groupDelete = await rawHttp(base, `${collectionPath}/${createdId}`, { method: 'DELETE', headers: auth })
  assert.equal(groupDelete.status, 409)
  assert.equal((JSON.parse(groupDelete.body) as { error: { code: string } }).error.code, 'schedule_group')

  await f.resources.scheduleStore.commit(
    f.resources.scheduleStore.revision(),
    (): void => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((row) => {
        if (row.record.id !== createdId) return row
        const { groupId: _groupId, ...rest } = row
        return { ...rest, pendingLaunch: { runId: 'pending', occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' } }
      }),
    }),
  )
  const pendingDelete = await rawHttp(base, `${collectionPath}/${createdId}`, { method: 'DELETE', headers: auth })
  assert.equal(pendingDelete.status, 409)
  assert.equal((JSON.parse(pendingDelete.body) as { error: { code: string } }).error.code, 'schedule_busy')
  for (const response of [invalid, missingProject, expired, groupDelete, pendingDelete]) {
    for (const secret of [token, directory, f.directory, marker, ' at ']) assert.equal(response.body.includes(secret), false)
  }
})

test('automation API storage normalizes legacy settings without manageSchedules to false', async (context: TestContext): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-automation-api-legacy-'))
  context.after(async (): Promise<void> => {
    await rm(directory, { recursive: true, force: true })
  })
  await writeFile(join(directory, 'automation-api.json'), JSON.stringify(snapshotEnvelope(1, { revision: 2, settings: { enabled: true, port: 4789 }, tokenEncrypted: null, tokenHint: null })))
  const storage = await openAutomationApiStorage(directory, fakeCrypto(false), 'darwin', (): void => {})
  try {
    const state = storage.state()
    assert.equal(state.revision, 2)
    assert.equal(state.settings.enabled, true)
    assert.equal(state.settings.port, 4789)
    assert.equal(state.settings.manageSchedules, false)
  } finally {
    await storage.close()
  }
})

test('automation HTTP API rechecks manageSchedules after reading a slow body and denies in-flight management', async (context: TestContext): Promise<void> => {
  const fixture = await openHostHttpApiFixture(context)
  const { f, service, base, token, port } = fixture
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  await service.save({
    scopeId: 'scope',
    generation: 'generation',
    expectedRevision: storageRevision(service),
    settings: { enabled: true, port, manageSchedules: true },
  })
  const collectionPath = `/v1/projects/${f.project.id}/schedules`
  const payload = JSON.stringify({ title: 'Slow body schedule', prompt: 'Prompt', every_seconds: 3600, target: { kind: 'new-session' } })
  const request = httpRequest(`${base}${collectionPath}`, { method: 'POST', headers: auth })
  const outcome = new Promise<{ status: number; body: string }>((resolve, reject): void => {
    request.on('response', (response): void => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string): void => {
        body += chunk
      })
      response.on('end', (): void => resolve({ status: response.statusCode ?? 0, body }))
    })
    request.on('error', reject)
  })
  request.write(payload.slice(0, 40))
  await tick(30)
  await service.save({
    scopeId: 'scope',
    generation: 'generation',
    expectedRevision: storageRevision(service),
    settings: { enabled: true, port, manageSchedules: false },
  })
  request.end(payload.slice(40))
  const response = await outcome
  assert.equal(response.status, 403)
  assert.equal((JSON.parse(response.body) as { error: { code: string } }).error.code, 'manage_schedules_disabled')
  assert.equal(
    f.schedules.list({ projectId: f.project.id }).tasks.some((task) => task.record.title === 'Slow body schedule'),
    false,
  )
})
