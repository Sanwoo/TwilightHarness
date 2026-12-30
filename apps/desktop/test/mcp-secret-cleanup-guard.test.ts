import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { McpServer } from '@workspace/shared/capabilities'
import { saveMcpSettingsGuarded } from '../src/app/privileged-actions/capabilities.ts'
import type { TrustedConfirmation, TrustedConfirmationRequest } from '../src/kernel/policy/index.ts'

const scope = { scopeId: 'scope', generation: 'generation' }
const oldServer: McpServer = {
  serverName: 'old',
  enabled: false,
  transport: 'stdio',
  command: 'echo',
  args: [],
  env: { TOKEN: { secretRef: 'old_ref' } },
}

const createHarness = (initial: { servers: McpServer[]; secretRefs: string[]; secretValues: Record<string, string>; revision: number }) => {
  const state = { ...initial, saves: 0 }
  const mcp = {
    view: () => ({ revision: state.revision, servers: structuredClone(state.servers), pluginServers: [], secretRefs: [...state.secretRefs], protectedStorage: true, connections: [] }),
    previewSecrets: async (refs: string[]) => Object.fromEntries(refs.flatMap((ref) => (Object.hasOwn(state.secretValues, ref) ? [[ref, state.secretValues[ref]!]] : []))),
    save: async (input: { servers: McpServer[]; secrets: Record<string, string | null> }) => {
      state.saves++
      state.servers = structuredClone(input.servers)
      for (const [ref, value] of Object.entries(input.secrets)) {
        if (value === null) delete state.secretValues[ref]
        else state.secretValues[ref] = value
      }
      const referenced = new Set(
        input.servers.flatMap((server) => Object.values(server.transport === 'stdio' ? server.env : server.headers).flatMap((binding) => ('secretRef' in binding ? [binding.secretRef] : []))),
      )
      for (const ref of Object.keys(state.secretValues)) if (!referenced.has(ref)) delete state.secretValues[ref]
      state.secretRefs = Object.keys(state.secretValues)
      state.revision++
      return mcp.view()
    },
  }
  const resources = { scope, assertScope: (): void => {}, mcp }
  const controller = { use: <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(resources)) } as never
  const requests: TrustedConfirmationRequest[] = []
  let allow = false
  let duringConfirm: (() => void) | undefined
  const trusted: TrustedConfirmation = {
    confirm: async (request) => {
      requests.push(request)
      duringConfirm?.()
      duringConfirm = undefined
      return allow
    },
  }
  return {
    state,
    requests,
    controller,
    trusted,
    setAllow: (value: boolean) => {
      allow = value
    },
    setDuringConfirm: (action: () => void) => {
      duringConfirm = action
    },
  }
}

const inputFor = (servers: McpServer[], expectedRevision: number, secrets: Record<string, string | null> = {}) => ({
  ...scope,
  expectedRevision,
  servers,
  secrets,
  persistence: 'memory' as const,
})

test('MCP guarded save confirms implicit cleanup of unreferenced refs and keeps no-cleanup behavior unchanged', async (): Promise<void> => {
  const harness = createHarness({ servers: [oldServer], secretRefs: ['old_ref'], secretValues: { old_ref: 'secret-value' }, revision: 1 })
  await assert.rejects(saveMcpSettingsGuarded(harness.controller, harness.trusted, inputFor([], 1)), /操作已取消/)
  const confirmation = harness.requests.at(-1)!
  assert.equal(confirmation.kind, 'mcp-settings')
  assert.match(confirmation.detail, /本次更新的密钥引用：old_ref/)
  assert.equal(confirmation.detail.includes('secret-value'), false)
  assert.equal(harness.state.saves, 0)
  harness.setAllow(true)
  await saveMcpSettingsGuarded(harness.controller, harness.trusted, inputFor([], 1))
  assert.equal(harness.state.saves, 1)
  assert.deepEqual(harness.state.secretRefs, [])

  harness.setAllow(false)
  harness.requests.length = 0
  await saveMcpSettingsGuarded(harness.controller, harness.trusted, inputFor([{ serverName: 'plain', enabled: false, transport: 'stdio', command: 'echo', args: [], env: {} }], 2))
  assert.equal(harness.state.saves, 2)
  assert.equal(harness.requests.length, 0, 'saves without explicit or implicit ref changes keep the old confirmation path')
})

test('MCP guarded save does not duplicate explicit secret cleanup in confirmation', async (): Promise<void> => {
  const harness = createHarness({ servers: [oldServer], secretRefs: ['old_ref'], secretValues: { old_ref: 'secret-value' }, revision: 1 })
  harness.setAllow(true)
  await saveMcpSettingsGuarded(harness.controller, harness.trusted, inputFor([], 1, { old_ref: null }))
  assert.equal(harness.requests.length, 1)
  const detail = harness.requests[0]!.detail
  assert.equal(detail.match(/old_ref/g)?.length, 1)
  assert.equal(harness.state.saves, 1)
})

test('MCP guarded save rejects drift when auto-cleaned refs or values change during confirmation', async (): Promise<void> => {
  for (const mutate of [
    (state: { servers: McpServer[]; secretRefs: string[]; secretValues: Record<string, string> }) => {
      state.secretRefs = []
      state.secretValues = {}
    },
    (state: { servers: McpServer[]; secretRefs: string[]; secretValues: Record<string, string> }) => {
      state.secretValues.old_ref = 'changed-during-confirm'
    },
  ]) {
    const harness = createHarness({ servers: [oldServer], secretRefs: ['old_ref'], secretValues: { old_ref: 'secret-value' }, revision: 1 })
    harness.setAllow(true)
    harness.setDuringConfirm(() => mutate(harness.state))
    await assert.rejects(saveMcpSettingsGuarded(harness.controller, harness.trusted, inputFor([], 1)), /MCP 设置或密钥已变化/)
    assert.equal(harness.requests.length, 1)
    assert.equal(harness.state.saves, 0, 'changed cleanup baseline must not persist')
  }
})

test('MCP guarded save rejects plugin and OAuth reserved secret refs before confirmation', async (): Promise<void> => {
  const harness = createHarness({ servers: [oldServer], secretRefs: ['old_ref'], secretValues: { old_ref: 'secret-value' }, revision: 1 })
  harness.setAllow(true)
  for (const ref of ['plugin_ref', 'oauth_tok_ref', 'oauth_client_ref']) {
    const server: McpServer = {
      serverName: 'manual',
      enabled: false,
      transport: 'stdio',
      command: 'echo',
      args: [],
      env: { TOKEN: { secretRef: ref } },
    }
    await assert.rejects(saveMcpSettingsGuarded(harness.controller, harness.trusted, inputFor([server], 1)), /保留前缀/)
  }
  await assert.rejects(saveMcpSettingsGuarded(harness.controller, harness.trusted, inputFor([], 1, { plugin_ref: null })), /保留前缀/)
  assert.equal(harness.requests.length, 0)
  assert.equal(harness.state.saves, 0)
})
