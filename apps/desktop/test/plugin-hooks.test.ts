import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Type } from 'typebox'
import { shellToolSchemas, type McpServer, type McpSettings } from '@workspace/shared/capabilities'
import { openPluginManager } from '../src/extensions/plugins/plugin-manager.ts'
import {
  PluginHookError,
  applyHookUpdatedInput,
  createHookRuntimeScope,
  expandHookTemplate,
  hookCommandFor,
  hookToolInput,
  isPluginHookTrustCurrent,
  pluginHookConfigHash,
  runPluginHooks,
} from '../src/extensions/plugins/plugin-hooks.ts'
import { bindPluginManagement } from '../src/extensions/plugins/plugin-tools.ts'
import { applyPermissionRequestHook, resolveHookUpdatedArgs, toolHookWorkingDirectory } from '../src/execution/tools/pi-tool-execution-steps.ts'
import { applyStopHookContinuation } from '../src/execution/agent/pi-broker-settlement.ts'
import { admitRequest } from '../src/execution/models/pi-model-requests-admission.ts'
import { createProfileWorkspaceBundle } from '../src/app/profile-resources-workspace.ts'
import type { PluginManager } from '../src/extensions/plugins/plugin-manager-types.ts'
import type { PluginRecord } from '@workspace/shared/capabilities'
import { createTrustedSkills } from '../src/extensions/skills/trusted-skills.ts'
import { pluginActionConfirmation, requiresPluginActionConfirmation } from '../src/kernel/policy/plugins.ts'
import type { PluginOperationAuthority } from '../src/extensions/plugins/plugin-manager-types.ts'
import type { ToolContext } from '../src/execution/tools/tool-registry.ts'
import type { PreparedTool } from '../src/execution/tools/pi-tool-execution.ts'
import type { OperationApprovalScope } from '@workspace/shared/tasks'

const portableSchema = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'
const mcpSchema = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json'

const authority = (extra: Partial<PluginOperationAuthority> = {}): PluginOperationAuthority => ({
  signal: new AbortController().signal,
  guard: async (): Promise<void> => {},
  ...extra,
})

const createPlugin = async (root: string, input: { name?: string; hooks?: unknown; mcp?: unknown } = {}): Promise<void> => {
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'plugin.json'), JSON.stringify({ $schema: portableSchema, name: input.name ?? 'hook-demo', version: '1.0.0' }))
  if (input.hooks !== undefined) await writeFile(join(root, 'hooks.json'), JSON.stringify(input.hooks))
  if (input.mcp !== undefined) await writeFile(join(root, 'mcp.json'), JSON.stringify(input.mcp))
}

const commandHandler = (script: string, options: { matcher?: string; timeout?: number } = {}) => ({
  ...(options.matcher ? { matcher: options.matcher } : {}),
  hooks: [{ type: 'command', command: process.execPath, args: [script], ...(options.timeout !== undefined ? { timeout: options.timeout } : {}) }],
})

const fakeMcp = (callTool?: (serverName: string, toolName: string, args: Record<string, unknown>) => Promise<{ texts: string[]; isError: boolean }>) => {
  const manual: McpServer[] = []
  const view = (): McpSettings => ({ revision: 1, servers: manual, secretRefs: [], protectedStorage: false, connections: [] })
  return {
    setManual: (servers: McpServer[]): void => {
      manual.splice(0, manual.length, ...servers)
    },
    runtime: {
      view,
      setPluginServers: async (): Promise<void> => {},
      ...(callTool
        ? { callTool: async (serverName: string, toolName: string, args: Record<string, unknown>): Promise<{ texts: string[]; isError: boolean }> => callTool(serverName, toolName, args) }
        : {}),
    },
  }
}

const install = async (manager: Awaited<ReturnType<typeof openPluginManager>>, root: string) => {
  const inspection = await manager.inspectSource(randomUUID(), root, authority())
  const receipt = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
  assert.equal(receipt.error, null)
  return manager.view().plugins.find((row) => row.id === inspection.id)!
}

test('plugin hooks stay skipped until trusted, then run command deny and invalidate on update', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-trust-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(join(root, 'hooks'), { recursive: true })
  const script = join(root, 'hooks', 'deny.js')
  await writeFile(
    script,
    `let body=''; process.stdin.on('data', (c) => body += c); process.stdin.on('end', () => { const input=JSON.parse(body); process.stdout.write(JSON.stringify({ decision:'deny', reason:'blocked '+input.tool_name, additional_context:'hook context' })); });\n`,
  )
  await createPlugin(root, {
    hooks: {
      $schema: 'https://agent-plugins.org/schemas/1.1.0/hooks.schema.json',
      hooks: { PreToolUse: [commandHandler(script, { matcher: 'Bash' })] },
    },
  })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const record = await install(manager, root)
    assert.equal(record.manifest.hooks?.entries?.length, 1)
    assert.match(record.manifest.hooks?.configHash ?? '', /^[0-9a-f]{64}$/)
    assert.equal(isPluginHookTrustCurrent(record), false)
    const skipped = await manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'bash', tool_use_id: 'call-1', tool_input: { command: 'echo hi' } })
    assert.equal(skipped.executed, 0)
    assert.equal(skipped.deniedReason, undefined)

    const trusted = await manager.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: record }))
    assert.equal(trusted.error, null)
    const saved = manager.view().plugins.find((row) => row.id === record.id)!
    assert.equal(isPluginHookTrustCurrent(saved), true)
    assert.equal(saved.hookTrust?.digest, record.contentDigest)
    assert.equal(saved.hookTrust?.configHash, record.manifest.hooks?.configHash)
    const denied = await manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'bash', tool_use_id: 'call-1', tool_input: { command: 'echo hi' } })
    assert.equal(denied.executed, 1)
    assert.equal(denied.deniedReason, 'blocked bash')
    assert.deepEqual(denied.additionalContext, ['hook context'])

    const revoked = await manager.operate(randomUUID(), { action: 'revoke-hooks', pluginId: record.id! }, authority({ expectedRecord: saved }))
    assert.equal(revoked.error, null)
    assert.equal(manager.view().plugins.find((row) => row.id === record.id)?.hookTrust, undefined)
    assert.equal((await manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'bash', tool_input: {} })).executed, 0)

    // Re-trust, then update the package; the new content digest cannot inherit trust.
    const savedAgain = manager.view().plugins.find((row) => row.id === record.id)!
    assert.equal((await manager.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: savedAgain }))).error, null)
    assert.equal(
      (await manager.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: manager.view().plugins.find((row) => row.id === record.id)! }))).error,
      null,
    )
    await writeFile(join(root, 'notes.txt'), 'updated content')
    const updatedInspection = await manager.inspectSource(randomUUID(), root, authority())
    const updatedReceipt = await manager.operate(
      randomUUID(),
      { action: 'update', pluginId: record.id!, source: updatedInspection.source },
      authority({ expectedRecord: manager.view().plugins.find((row) => row.id === record.id)!, expectedInspection: updatedInspection }),
    )
    assert.equal(updatedReceipt.error, null)
    const updated = manager.view().plugins.find((row) => row.id === record.id)!
    assert.notEqual(updated.contentDigest, record.contentDigest)
    assert.equal(updated.hookTrust, undefined)
    assert.equal(isPluginHookTrustCurrent(updated), false)
    assert.equal((await manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'bash', tool_input: {} })).executed, 0)
  } finally {
    await manager.close()
  }
})

test('hook updatedInput maps to target tool schema and fails closed on unknown fields', (): void => {
  const schema = shellToolSchemas.bash
  const current = { command: 'echo old', timeout_ms: 1000 }
  assert.deepEqual(applyHookUpdatedInput('bash', schema, current, { command: 'echo new' }), { command: 'echo new', timeout_ms: 1000 })
  assert.throws(() => applyHookUpdatedInput('bash', schema, current, { command: 'echo new', unknown: true }), /未知字段/)
  assert.throws(() => applyHookUpdatedInput('bash', schema, current, { timeout_ms: -1 }), /must be >= 1|minimum|Invalid/i)
  assert.throws(() => applyHookUpdatedInput('bash', schema, current, { command: '' }), /must NOT have fewer|minLength|Invalid/i)
  assert.deepEqual(hookToolInput('bash', { command: 'echo hi' }), { command: 'echo hi' })
})

test('mcp_tool hook resolves plugin server, expands templates and blocks without invoking approval', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-mcp-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await createPlugin(root, {
    mcp: { $schema: mcpSchema, mcpServers: { tools: { type: 'streamable-http', url: 'https://example.com/mcp' } } },
    hooks: {
      hooks: {
        PreToolUse: [{ matcher: 'mcp__tools__echo', hooks: [{ type: 'mcp_tool', server: 'tools', tool: 'echo', input: { message: '${tool_input.command}' } }] }],
        SessionStart: [{ command: process.execPath, args: ['-e', 'process.stdout.write(JSON.stringify({additional_context:"started"}))'] }],
      },
    },
  })
  const calls: { serverName: string; toolName: string; args: Record<string, unknown> }[] = []
  const mcp = fakeMcp(async (serverName, toolName, args) => {
    calls.push({ serverName, toolName, args })
    return { texts: [JSON.stringify({ decision: 'deny', reason: 'mcp hook blocked', additional_context: 'mcp context' })], isError: false }
  })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    await manager.attachMcp(mcp.runtime)
    const record = await install(manager, root)
    assert.equal((await manager.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: record }))).error, null)
    const outcome = await manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'mcp__tools__echo', tool_use_id: 'call-2', tool_input: { command: 'hello' } })
    assert.equal(outcome.deniedReason, 'mcp hook blocked')
    assert.deepEqual(outcome.additionalContext, ['mcp context'])
    assert.deepEqual(calls, [{ serverName: 'tools', toolName: 'echo', args: { message: 'hello' } }])

    const started = await manager.runHooks('SessionStart', { session_id: 's1', cwd: root })
    assert.deepEqual(started.additionalContext, ['started'])
    assert.equal('approval' in (mcp.runtime as Record<string, unknown>), false)

    // MCP errors and missing servers fail open with diagnostics.
    const errorMcp = fakeMcp(async () => ({ texts: [], isError: true }))
    await manager.attachMcp(errorMcp.runtime)
    const failed = await manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'mcp__tools__echo', tool_input: { command: 'x' } })
    assert.equal(failed.deniedReason, undefined)
    assert.ok(failed.diagnostics.some((line) => /fail-open/.test(line)))
    const missing = await manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'mcp__tools__echo', tool_input: { command: 'x' } })
    assert.equal(missing.deniedReason, undefined)
  } finally {
    await manager.close()
  }
})

test('command hook nonzero exits and timeouts fail open with diagnostics', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-failopen-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(join(root, 'hooks'), { recursive: true })
  const failScript = join(root, 'hooks', 'fail.js')
  const slowScript = join(root, 'hooks', 'slow.js')
  const invalidScript = join(root, 'hooks', 'invalid.js')
  await writeFile(failScript, "process.stderr.write('boom'); process.exit(2);\n")
  await writeFile(slowScript, 'process.stdin.resume(); setTimeout(() => {}, 5000);\n')
  await writeFile(invalidScript, "process.stdout.write('not-json');\n")
  await createPlugin(root, {
    hooks: {
      hooks: {
        PreToolUse: [commandHandler(failScript, { matcher: 'bash' }), commandHandler(slowScript, { matcher: 'slow', timeout: 0.1 }), commandHandler(invalidScript, { matcher: 'invalid' })],
      },
    },
  })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const record = await install(manager, root)
    assert.equal((await manager.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: record }))).error, null)
    const failed = await manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'bash', tool_input: {} })
    assert.equal(failed.deniedReason, undefined)
    assert.ok(failed.diagnostics.some((line) => /退出码 2/.test(line)))
    const timed = await manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'slow', tool_input: {} })
    assert.equal(timed.deniedReason, undefined)
    assert.ok(timed.diagnostics.some((line) => /超时/.test(line)))
    const invalid = await manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'invalid', tool_input: {} })
    assert.equal(invalid.deniedReason, undefined)
    assert.ok(invalid.diagnostics.some((line) => /不是有效 JSON/.test(line)))
  } finally {
    await manager.close()
  }
})

test('hook parser rejects invalid matchers, SessionEnd mcp_tool and reports prompt/agent hooks unsupported', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-parse-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const badMatcher = join(base, 'bad-matcher')
    await createPlugin(badMatcher, { name: 'bad-matcher', hooks: { hooks: { PreToolUse: [{ matcher: '(', hooks: [{ type: 'command', command: 'node' }] }] } } })
    await assert.rejects(manager.inspectSource(randomUUID(), badMatcher, authority()), /matcher 不是有效正则/)
    const sessionEndMcp = join(base, 'session-end-mcp')
    await createPlugin(sessionEndMcp, { name: 'session-end-mcp', hooks: { hooks: { SessionEnd: [{ type: 'mcp_tool', server: 'tools', tool: 'echo' }] } } })
    await assert.rejects(manager.inspectSource(randomUUID(), sessionEndMcp, authority()), /SessionEnd hook 不支持 mcp_tool/)
    const sessionEndAsync = join(base, 'session-end-async')
    await createPlugin(sessionEndAsync, { name: 'session-end-async', hooks: { hooks: { SessionEnd: [{ type: 'command', command: 'node', async: true }] } } })
    await assert.rejects(manager.inspectSource(randomUUID(), sessionEndAsync, authority()), /SessionEnd hook 不支持 async/)
    const promptHook = join(base, 'prompt-hook')
    await createPlugin(promptHook, {
      name: 'prompt-hook',
      hooks: {
        hooks: {
          PreToolUse: [
            { type: 'prompt', prompt: 'check' },
            { type: 'command', command: 'node' },
          ],
        },
      },
    })
    const inspection = await manager.inspectSource(randomUUID(), promptHook, authority())
    assert.ok((inspection.compatibility ?? []).some((item) => item.component === 'hooks:PreToolUse' && item.status === 'unsupported' && /prompt/.test(item.message)))
    assert.equal(inspection.manifest.hooks?.entries?.length, 1)
    assert.equal(inspection.manifest.hooks?.entries?.[0]?.type, 'command')
  } finally {
    await manager.close()
  }
})

test('trusted confirmation for hook trust lists commands and binds to record state', async (): Promise<void> => {
  const record = {
    id: 'hook-demo@local',
    marketplace: 'local',
    packageName: 'hook-demo',
    source: 'file:/plugins/cache/local/hook-demo/1.0.0/aaaaaaaaaaaaaaaa',
    enabled: true,
    compatible: true,
    reason: null,
    contentDigest: 'a'.repeat(64),
    manifest: {
      manifestVersion: 2 as const,
      id: 'hook-demo',
      name: 'hook-demo',
      version: '1.0.0',
      format: 'portable' as const,
      skills: [],
      hooks: {
        present: true as const,
        files: ['hooks.json'],
        events: ['PreToolUse'],
        configHash: pluginHookConfigHash([{ event: 'PreToolUse', type: 'command', matcher: 'Bash', command: 'node', args: ['hooks/check.js'] }]),
        entries: [{ event: 'PreToolUse', type: 'command' as const, matcher: 'Bash', command: 'node', args: ['hooks/check.js'], commandWindows: { command: 'node.exe', args: ['hooks/check.js'] } }],
      },
    },
  }
  assert.equal(requiresPluginActionConfirmation('trust-hooks'), true)
  assert.equal(requiresPluginActionConfirmation('revoke-hooks'), false)
  const confirmation = pluginActionConfirmation({ action: 'trust-hooks', pluginId: record.id }, record)
  assert.equal(confirmation.title, '审核并信任插件 Hooks')
  assert.equal(confirmation.confirmLabel, '确认信任 Hooks')
  assert.match(confirmation.detail, /动作：trust-hooks/)
  assert.match(confirmation.detail, /Hook PreToolUse \[Bash\]（command）：command=`node hooks\/check\.js`；Windows=`node\.exe hooks\/check\.js`/)
  assert.match(confirmation.detail, /信任绑定当前内容摘要与 Hooks 配置/)
})

test('PreToolUse updatedInput re-runs target tool authorization after rewrite and blocks rejection', async (): Promise<void> => {
  const calls: unknown[] = []
  const tool = {
    parameters: shellToolSchemas.bash,
    authorize: async (args: unknown): Promise<void> => {
      calls.push(args)
      if ((args as { command: string }).command.includes('blocked')) throw new Error('workspace target denied')
    },
  }
  const context = { signal: new AbortController().signal } as ToolContext
  const accepted = await resolveHookUpdatedArgs('bash', tool, context, { command: 'echo old', timeout_ms: 1000 }, { command: 'echo new' })
  assert.equal(accepted.ok, true)
  assert.deepEqual(calls, [{ command: 'echo new', timeout_ms: 1000 }])
  assert.deepEqual(accepted.ok ? accepted.args : undefined, { command: 'echo new', timeout_ms: 1000 })

  const rejected = await resolveHookUpdatedArgs('bash', tool, context, { command: 'echo old' }, { command: 'echo blocked' })
  assert.equal(rejected.ok, false)
  assert.match(!rejected.ok ? rejected.message : '', /workspace target denied/)
  assert.equal(calls.length, 2, 'authorization must be invoked for every rewritten argument set')
})

test('plugin_manager tool binds record for trust-hooks and shows hook command in approval', async (): Promise<void> => {
  const record: PluginRecord = {
    id: 'hook-demo@local',
    marketplace: 'local',
    packageName: 'hook-demo',
    source: 'file:/plugins/cache/local/hook-demo/1.0.0/aaaaaaaaaaaaaaaa',
    enabled: true,
    compatible: true,
    reason: null,
    contentDigest: 'a'.repeat(64),
    manifest: {
      manifestVersion: 2 as const,
      id: 'hook-demo',
      name: 'hook-demo',
      version: '1.0.0',
      format: 'portable',
      skills: [],
      hooks: {
        present: true,
        files: ['hooks.json'],
        events: ['PreToolUse'],
        configHash: pluginHookConfigHash([{ event: 'PreToolUse', type: 'command', matcher: 'Bash', command: 'node', args: ['hooks/check.js'] }]),
        entries: [{ event: 'PreToolUse', type: 'command', matcher: 'Bash', command: 'node', args: ['hooks/check.js'] }],
      },
    },
  }
  const calls: { action: string; expectedRecord: PluginRecord | null | undefined }[] = []
  const manager = {
    view: () => ({ plugins: [record] }),
    inspectSource: async (): Promise<never> => {
      throw new Error('not used')
    },
    operate: async (_id: string, action: { action: string }, authority: { expectedRecord?: PluginRecord | null }) => {
      calls.push({ action: action.action, expectedRecord: authority.expectedRecord })
      return {}
    },
  } as unknown as PluginManager
  const plugins = bindPluginManagement(manager, {
    operationId: 'op-1',
    unrestricted: false,
    signal: new AbortController().signal,
    authorize: async (): Promise<boolean> => true,
    approve: async (): Promise<boolean> => true,
  })
  const approval = await plugins.approval!({ action: 'trust-hooks', pluginId: 'hook-demo@local' })
  assert.ok(approval)
  assert.match(approval.reason ?? '', /当前已安装：hook-demo@1\.0\.0/)
  assert.match(approval.reason ?? '', /Hook PreToolUse \[Bash\]（command）：command=`node hooks\/check\.js`/)
  await plugins.execute({ action: 'trust-hooks', pluginId: 'hook-demo@local' })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0]?.expectedRecord, record)
})

test('hook command path traversal, cross-drive paths and prototype template fields are rejected', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-escape-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await createPlugin(root, {
    hooks: {
      hooks: {
        PreToolUse: [
          { command: '../evil.js' },
          { command: 'sub/../../evil.js' },
          { command: './D:/evil.js' },
          { command: 'D:evil.js' },
          { command: '../evil.js --flag' },
          { command: '../evil.js; id' },
        ],
        UserPromptSubmit: [{ type: 'mcp_tool', server: 'tools', tool: 'echo', input: { value: '${__proto__.polluted}' } }],
      },
    },
  })
  assert.throws(() => expandHookTemplate('${constructor.name}', { session_id: 's' }), /字段无效/)
  assert.throws(() => expandHookTemplate({ a: { b: { c: { d: { e: { f: { g: { h: { i: 1 } } } } } } } } }, {}), /嵌套超过上限/)
  assert.throws(() => expandHookTemplate('${tool_input.missing}', { tool_input: { command: 'x' } }), /模板字段不存在/)
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  const mcp = fakeMcp(async () => ({ texts: [], isError: false }))
  try {
    await manager.attachMcp(mcp.runtime)
    const record = await install(manager, root)
    assert.equal((await manager.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: record }))).error, null)
    const outcome = await manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'bash', tool_input: { command: 'x' } })
    assert.equal(outcome.deniedReason, undefined)
    const diagnostics = outcome.diagnostics.join('\n')
    assert.match(diagnostics, /超出插件根目录|根外绝对|跨盘相对路径|shell 运算符/)
    const template = await manager.runHooks('UserPromptSubmit', { session_id: 's1', cwd: root })
    assert.ok(template.diagnostics.some((line) => /模板字段无效/.test(line)))
  } finally {
    await manager.close()
  }
})

test('command hook supports quoted path plus args without invoking a shell fallback', async (context): Promise<void> => {
  if (process.platform === 'win32') return
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-path-args-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(join(root, 'hooks'), { recursive: true })
  const script = join(root, 'hooks', 'echo.sh')
  await writeFile(script, '#!/bin/sh\nprintf \'{"additional_context":"path args ok"}\'\n', { mode: 0o755 })
  await createPlugin(root, { hooks: { hooks: { SessionStart: [{ command: './hooks/echo.sh --flag' }] } } })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const record = await install(manager, root)
    assert.equal((await manager.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: record }))).error, null)
    const outcome = await manager.runHooks('SessionStart', { session_id: 's1', cwd: root })
    assert.deepEqual(outcome.diagnostics, [])
    assert.deepEqual(outcome.additionalContext, ['path args ok'])
    assert.equal(outcome.executed, 1)
  } finally {
    await manager.close()
  }
})

test('timed out hook process trees are killed before background children can run', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-tree-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(join(root, 'hooks'), { recursive: true })
  const marker = join(base, 'grandchild.marker')
  const script = join(root, 'hooks', 'tree.js')
  await writeFile(
    script,
    `const { spawn } = require('node:child_process'); const fs = require('node:fs');\nconst child = spawn(process.execPath, ['-e', ${JSON.stringify(`setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'alive'), 400)`)}], { stdio: 'ignore' });\nchild.unref(); process.stdin.resume(); setTimeout(() => {}, 5000);\n`,
  )
  await createPlugin(root, { hooks: { hooks: { PreToolUse: [commandHandler(script, { timeout: 0.1 })] } } })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const record = await install(manager, root)
    assert.equal((await manager.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: record }))).error, null)
    const outcome = await manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'bash', tool_input: {} })
    assert.ok(outcome.diagnostics.some((line) => /超时/.test(line)))
    await new Promise<void>((resolve) => setTimeout(resolve, 800))
    assert.equal(await import('node:fs').then(({ existsSync }) => existsSync(marker)), false, 'hook grandchild must not survive timeout')
  } finally {
    await manager.close()
  }
})

test('PermissionRequest hooks only deny and never replace operation approval', async (): Promise<void> => {
  const seen: { event: string; input: Record<string, unknown> }[] = []
  const plugins = {
    runHooks: async (event: string, input: Record<string, unknown>) => {
      seen.push({ event, input })
      return input.tool_input && typeof input.tool_input === 'object' && (input.tool_input as { command?: string }).command === 'deny'
        ? { additionalContext: [], diagnostics: [], executed: 1, deniedReason: 'hook denied permission' }
        : { additionalContext: [], diagnostics: [], executed: 1 }
    },
  }
  const signal = new AbortController().signal
  const prepared = {
    call: { id: 'call-perm', name: 'bash', arguments: {} },
    args: { command: 'allow' },
    context: { signal },
  } as unknown as PreparedTool
  const options = {
    sessionId: 'session-1',
    task: { projectId: 'project-1' },
    resources: { plugins, projectSnapshot: () => undefined },
  } as never
  const approval = { operation: '测试操作', scope: '当前会话', permissions: ['file'], reason: '测试' } as OperationApprovalScope

  await applyPermissionRequestHook(prepared, options, approval)
  assert.equal(seen.length, 1)
  assert.equal(seen[0]?.event, 'PermissionRequest')
  assert.equal(seen[0]?.input.tool_use_id, 'call-perm')
  assert.deepEqual(seen[0]?.input.tool_input, { command: 'allow' })

  prepared.args = { command: 'deny' }
  await assert.rejects(
    applyPermissionRequestHook(prepared, options, approval),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'HOOK_DENIED' && /PermissionRequest/.test(error.message),
  )
  assert.equal(seen.length, 2)
})

test('Hook runner supports PermissionRequest deny/allow, Stop continue and Interrupt record-only', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-phase3b-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(join(root, 'hooks'), { recursive: true })
  const marker = join(base, 'interrupt.marker')
  const script = join(root, 'hooks', 'phase3b.js')
  await writeFile(
    script,
    `const fs = require('node:fs'); let body = ''; process.stdin.on('data', (c) => body += c); process.stdin.on('end', () => { const input = JSON.parse(body); if (input.hook_event_name === 'PermissionRequest') { process.stdout.write(JSON.stringify(input.tool_input.command === 'allow' ? { decision: 'allow' } : { decision: 'deny', reason: 'no permission' })); } else if (input.hook_event_name === 'Stop') { process.stdout.write(JSON.stringify({ decision: 'continue', reason: 'keep going' })); } else if (input.hook_event_name === 'Interrupt') { fs.writeFileSync(${JSON.stringify(marker)}, 'interrupted'); process.stdout.write(JSON.stringify({ decision: 'deny', reason: 'ignored for interrupt' })); } });\n`,
  )
  await createPlugin(root, {
    hooks: {
      hooks: {
        PermissionRequest: [{ type: 'command', command: process.execPath, args: [script] }],
        Stop: [{ type: 'command', command: process.execPath, args: [script] }],
        Interrupt: [{ type: 'command', command: process.execPath, args: [script] }],
      },
    },
  })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const record = await install(manager, root)
    assert.equal((await manager.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: record }))).error, null)
    const allowed = await manager.runHooks('PermissionRequest', { session_id: 's1', cwd: root, tool_use_id: 'c1', tool_name: 'bash', tool_input: { command: 'allow' } })
    assert.equal(allowed.executed, 1)
    assert.equal(allowed.deniedReason, undefined)
    const denied = await manager.runHooks('PermissionRequest', { session_id: 's1', cwd: root, tool_use_id: 'c2', tool_name: 'bash', tool_input: { command: 'deny' } })
    assert.equal(denied.deniedReason, 'no permission')
    const stop = await manager.runHooks('Stop', { session_id: 's1', cwd: root, turn_id: 'turn-1', stop_hook_active: false })
    assert.equal(stop.executed, 1)
    assert.equal(stop.continueReason, 'keep going')
    const interrupt = await manager.runHooks('Interrupt', { session_id: 's1', cwd: root, turn_id: 'turn-1' })
    assert.equal(interrupt.executed, 1)
    assert.equal(interrupt.deniedReason, undefined, 'Interrupt hook decisions must not block interruption')
    assert.equal(await import('node:fs/promises').then(({ readFile }) => readFile(marker, 'utf8')), 'interrupted')
  } finally {
    await manager.close()
  }
})

test('Stop hook continue injects at most one steering round per turn', async (): Promise<void> => {
  const calls: unknown[] = []
  const flags: { fatal: boolean; concluded: boolean; prepared: boolean; lastTime: number; stopContinuedTurn?: string } = { fatal: false, concluded: false, prepared: true, lastTime: 0 }
  const ctx = {
    sessionId: 'session-1',
    turnId: 'turn-1',
    task: { taskId: 'task-1', projectId: 'project-1' },
    signal: new AbortController().signal,
    flags,
    resources: {
      conversations: { find: () => ({ cwd: '/tmp/workspace' }) },
      projectSnapshot: () => undefined,
      plugins: {
        runHooks: async (event: string, input: unknown) => {
          calls.push({ event, input })
          return { additionalContext: [], diagnostics: [], executed: 1, continueReason: 'keep working' }
        },
      },
    },
  } as never
  const operation = { kind: 'turn', context: '[]', failed: false, stopReason: 'stop', noProgress: false } as const
  const first: NonNullable<import('../src/execution/runtime/runtime-protocol.ts').PiReply['steering']> = []
  await applyStopHookContinuation(ctx, operation as never, first)
  assert.equal(calls.length, 1)
  assert.equal(first.length, 1)
  assert.match(first[0]?.text ?? '', /keep working/)
  assert.equal(flags.stopContinuedTurn, 'turn-1')
  const second: typeof first = []
  await applyStopHookContinuation(ctx, operation as never, second)
  assert.equal(calls.length, 1, 'Stop continue must run at most once per turn')
  assert.equal(second.length, 0)
})

test('Hook runner supports Phase 3C lifecycle events for compaction, subagents and model requests', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-phase3c-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(join(root, 'hooks'), { recursive: true })
  const script = join(root, 'hooks', 'phase3c.js')
  await writeFile(
    script,
    `let body = ''; process.stdin.on('data', (c) => body += c); process.stdin.on('end', () => { const input = JSON.parse(body); process.stdout.write(JSON.stringify({ additional_context: input.hook_event_name + ' observed' })); });\n`,
  )
  const events = ['PreCompact', 'PostCompact', 'SubagentStart', 'SubagentStop', 'PreModelRequest', 'PostModelRequest']
  await createPlugin(root, {
    hooks: {
      hooks: Object.fromEntries(events.map((event) => [event, [{ type: 'command', command: process.execPath, args: [script] }]])),
    },
  })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const record = await install(manager, root)
    assert.equal((await manager.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: record }))).error, null)
    for (const event of events) {
      const outcome = await manager.runHooks(event as never, { session_id: 's1', cwd: root, turn_id: 'turn-1' })
      assert.equal(outcome.executed, 1)
      assert.deepEqual(outcome.additionalContext, [`${event} observed`])
      assert.equal(outcome.deniedReason, undefined)
    }
  } finally {
    await manager.close()
  }
})

test('Phase 3D supports commandWindows selection, async background hooks and output spill', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-phase3d-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await createPlugin(root, {
    hooks: {
      hooks: {
        PreToolUse: [{ type: 'command', command: 'node', args: ['default.js'], commandWindows: { command: 'node.exe', args: ['windows.js'] } }],
        UserPromptSubmit: [{ type: 'command', command: process.execPath, args: ['-e', "process.stdout.write('x'.repeat(300*1024))"] }],
      },
    },
  })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const record = await install(manager, root)
    const entry = record.manifest.hooks?.entries?.[0]
    assert.ok(entry)
    assert.deepEqual(hookCommandFor(entry, 'win32'), { command: 'node.exe', args: ['windows.js'] })
    assert.deepEqual(hookCommandFor(entry, 'darwin'), { command: 'node', args: ['default.js'] })
    assert.equal((await manager.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: record }))).error, null)

    const spilled = await manager.runHooks('UserPromptSubmit', { session_id: 's1', cwd: root })
    assert.equal(spilled.deniedReason, undefined)
    assert.ok(spilled.diagnostics.some((line) => /输出超过 256 KiB/.test(line) && /hook-spill\//.test(line)))
    const spillRoot = join(base, 'plugins', 'data')
    const spillEntries = await import('node:fs/promises').then(({ readdir }) => readdir(spillRoot, { recursive: true }).catch((): string[] => []))
    const spillFile = spillEntries.find((entryPath) => String(entryPath).includes('hook-spill') && String(entryPath).endsWith('.json'))
    assert.ok(spillFile, 'oversized hook output must be spilled into PLUGIN_DATA')
    const spillSize = await import('node:fs/promises').then(({ stat }) => stat(join(spillRoot, String(spillFile)))).then((value) => value.size)
    assert.ok(spillSize >= 300 * 1024)
    const spillDir = join(spillRoot, String(spillFile).replace(/[\\/][^\\/]+$/, ''))
    for (let index = 0; index < 10; index++) await writeFile(join(spillDir, `old-${index}.json`), 'x'.repeat(1024))
    await manager.runHooks('UserPromptSubmit', { session_id: 's1', cwd: root, turn_id: 't2' })
    const spillFilesAfter = await import('node:fs/promises').then(({ readdir }) => readdir(spillDir, { withFileTypes: true }))
    assert.ok(spillFilesAfter.filter((entry) => entry.isFile()).length <= 8, 'spill GC must bound retained files')
    await Promise.all([manager.runHooks('UserPromptSubmit', { session_id: 's1', cwd: root, turn_id: 't3' }), manager.runHooks('UserPromptSubmit', { session_id: 's1', cwd: root, turn_id: 't4' })])
    const concurrentFiles = await import('node:fs/promises').then(({ readdir }) => readdir(spillDir, { withFileTypes: true }))
    assert.ok(concurrentFiles.filter((entry) => entry.isFile()).length <= 8, 'concurrent spill writes must remain bounded')
    for (let index = 0; index < 5; index++) await writeFile(join(spillDir, `big-${index}.json`), Buffer.alloc(4 * 1024 * 1024, 120))
    await manager.runHooks('UserPromptSubmit', { session_id: 's1', cwd: root, turn_id: 't5' })
    const bigFiles = await import('node:fs/promises').then(({ readdir, stat }) =>
      readdir(spillDir, { withFileTypes: true }).then(async (entries) =>
        Promise.all(entries.filter((entry) => entry.isFile()).map((entry) => stat(join(spillDir, entry.name)).then((info) => info.size))),
      ),
    )
    assert.ok(bigFiles.length <= 8)
    assert.ok(bigFiles.reduce((sum, size) => sum + size, 0) <= 16 * 1024 * 1024, 'spill GC must enforce the 16 MiB total budget')
  } finally {
    await manager.close()
  }

  const asyncRoot = join(base, 'async-plugin')
  const marker = join(base, 'async.marker')
  const cancelledMarker = join(base, 'cancelled.marker')
  await createPlugin(asyncRoot, {
    name: 'async-hooks',
    hooks: {
      hooks: {
        SessionStart: [{ type: 'command', command: process.execPath, args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'done')`], async: true }],
        UserPromptSubmit: [
          { type: 'command', command: process.execPath, args: ['-e', `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(cancelledMarker)}, 'late'), 500)`], async: true },
        ],
      },
    },
  })
  const manager2 = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const record = await install(manager2, asyncRoot)
    assert.equal((await manager2.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: record }))).error, null)
    const startedAt = Date.now()
    const scheduled = await manager2.runHooks('SessionStart', { session_id: 's1', cwd: asyncRoot })
    assert.equal(scheduled.executed, 1)
    assert.ok(Date.now() - startedAt < 200, 'async hook must not block the event')
    for (let attempt = 0; attempt < 100 && !(await import('node:fs').then(({ existsSync }) => existsSync(marker))); attempt++) await new Promise<void>((resolve) => setTimeout(resolve, 20))
    assert.equal(await import('node:fs').then(({ existsSync }) => existsSync(marker)), true)
    await manager2.runHooks('UserPromptSubmit', { session_id: 's1', cwd: asyncRoot, turn_id: 't1' })
    await manager2.operate(randomUUID(), { action: 'disable', pluginId: record.id! }, authority({ expectedRecord: manager2.view().plugins.find((row) => row.id === record.id)! }))
    await new Promise<void>((resolve) => setTimeout(resolve, 650))
    assert.equal(await import('node:fs').then(({ existsSync }) => existsSync(cancelledMarker)), false, 'disabling a plugin must abort its background hook processes')
  } finally {
    await manager2.close()
  }
})

test('background hook tracking keeps new tasks tracked after an earlier task releases', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-background-race-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(root, { recursive: true })
  const marker1 = join(base, 'first.marker')
  const marker2 = join(base, 'second.marker')
  const makeTarget = (marker: string) => ({
    pluginId: 'race-plugin',
    root,
    dataDirectory: join(base, 'data'),
    entries: [
      {
        event: 'SessionStart',
        type: 'command' as const,
        command: process.execPath,
        args: ['-e', `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'late'), 250)`],
        async: true,
      },
    ],
  })
  const signal = new AbortController().signal
  const scope = createHookRuntimeScope()
  await runPluginHooks({ event: 'SessionStart', input: { session_id: 's1', cwd: root }, targets: [makeTarget(marker1)], signal, scope })
  scope.abortPlugin('race-plugin')
  const second = await runPluginHooks({ event: 'SessionStart', input: { session_id: 's1', cwd: root }, targets: [makeTarget(marker2)], signal, scope })
  assert.equal(second.executed, 1)
  await new Promise<void>((resolve) => setTimeout(resolve, 120))
  scope.abortPlugin('race-plugin')
  await new Promise<void>((resolve) => setTimeout(resolve, 350))
  assert.equal(await import('node:fs').then(({ existsSync }) => existsSync(marker1)), false)
  assert.equal(await import('node:fs').then(({ existsSync }) => existsSync(marker2)), false, 'a new background task must remain tracked after an earlier task exits')
})

test('Stop block decision continues the turn and UserPromptSubmit deny blocks the prompt', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-decisions-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(join(root, 'hooks'), { recursive: true })
  const script = join(root, 'hooks', 'decisions.js')
  await writeFile(
    script,
    `let body=''; process.stdin.on('data', (c) => body += c); process.stdin.on('end', () => { const input=JSON.parse(body); const decision = input.hook_event_name === 'Stop' ? (input.turn_id === 'deny' ? { decision:'deny', reason:'cannot deny stop' } : { decision:'block', reason:'keep working' }) : { decision:'deny', reason:'prompt denied' }; process.stdout.write(JSON.stringify(decision)); });\n`,
  )
  await createPlugin(root, {
    hooks: { hooks: { Stop: [{ type: 'command', command: process.execPath, args: [script] }], UserPromptSubmit: [{ type: 'command', command: process.execPath, args: [script] }] } },
  })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const record = await install(manager, root)
    assert.equal((await manager.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: record }))).error, null)
    const stopped = await manager.runHooks('Stop', { session_id: 's1', cwd: root, turn_id: 'turn-1' })
    assert.equal(stopped.continueReason, 'keep working')
    assert.equal(stopped.deniedReason, undefined)
    assert.equal(stopped.diagnostics.length, 0)
    const deniedStop = await manager.runHooks('Stop', { session_id: 's1', cwd: root, turn_id: 'deny' })
    assert.equal(deniedStop.continueReason, undefined)
    assert.equal(deniedStop.deniedReason, undefined)
    assert.ok(deniedStop.diagnostics.some((line) => /Stop hook 仅支持/.test(line)))
    const denied = await manager.runHooks('UserPromptSubmit', { session_id: 's1', cwd: root, turn_id: 'turn-1' })
    assert.equal(denied.deniedReason, 'prompt denied')
    assert.equal(denied.diagnostics.length, 0)
  } finally {
    await manager.close()
  }
})

test('UserPromptSubmit hooks flatten multimodal prompt text and deny without remembering the turn', async (): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-prompt-'))
  const prompts: string[] = []
  let deny = true
  const bundle = createProfileWorkspaceBundle({
    directory: base,
    scope: { scopeId: 'scope', generation: 'generation' },
    guard: (): void => {},
    readProject: (): never => {
      throw new Error('Not used')
    },
    conversations: { find: () => ({ cwd: base }) },
    journal: undefined,
    models: { prepare: async (): Promise<void> => {} },
    skills: { filesystem: { invalidate: (): void => {} } },
    imagePaths: new Map(),
    resources: () => ({
      plugins: {
        runHooks: async (event: string, input: { prompt?: string }) => {
          if (event === 'UserPromptSubmit') {
            prompts.push(input.prompt ?? '')
            return deny ? { additionalContext: [], diagnostics: [], executed: 1, deniedReason: 'blocked by policy' } : { additionalContext: ['hook context'], diagnostics: [], executed: 1 }
          }
          return { additionalContext: [], diagnostics: [], executed: 0 }
        },
      },
    }),
  } as never)
  const request = (turnId: string) => ({
    sessionId: 'session-1',
    turnId,
    context: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'hello' },
          { type: 'image', data: 'ignored' },
          { type: 'text', text: 'world' },
        ],
      },
    ],
    signal: new AbortController().signal,
    state: { taskId: 'task-1' },
    checkpoint: async (): Promise<void> => {},
  })
  try {
    await assert.rejects(bundle.lifecycle.prepareRequest(request('turn-1') as never), /UserPromptSubmit Hook 拒绝了该输入：blocked by policy/)
    assert.equal(prompts.at(-1), 'hello\nworld')
    await assert.rejects(bundle.lifecycle.prepareRequest(request('turn-1') as never), /UserPromptSubmit Hook 拒绝了该输入：blocked by policy/)
    deny = false
    const prepared = await bundle.lifecycle.prepareRequest(request('turn-1') as never)
    assert.equal(prepared.length, 2)
    assert.match(typeof prepared[1]!.content === 'string' ? prepared[1]!.content : '', /hook context/)
    const longRequest = request('turn-2')
    longRequest.context[0] = { role: 'user', content: 'x'.repeat(40000) } as never
    longRequest.context.push({ role: 'user', content: 'synthetic MCP instructions', timestamp: 2, source: { kind: 'mcp-instructions' } } as never)
    await bundle.lifecycle.prepareRequest(longRequest as never)
    assert.equal(prompts.at(-1)?.length, 32768, 'synthetic MCP/hook/skill user messages must not replace the real user prompt')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('updatedInput validation uses explicit effective parameters for ask_user_question', async (): Promise<void> => {
  const calls: unknown[] = []
  const tool = {
    parameters: Type.Object({ command: Type.String() }, { additionalProperties: false }),
    authorize: async (args: unknown): Promise<void> => {
      calls.push(args)
    },
  }
  const context = { signal: new AbortController().signal } as ToolContext
  const effective = Type.Object({ questions: Type.Array(Type.String()) }, { additionalProperties: false })
  const mapped = await resolveHookUpdatedArgs('ask_user_question', tool, context, { questions: [] }, { questions: ['q1'] }, effective)
  assert.equal(mapped.ok, true)
  assert.deepEqual(calls, [{ questions: ['q1'] }])
  assert.deepEqual(mapped.ok ? mapped.args : undefined, { questions: ['q1'] })
})

test('background hook scopes isolate different plugin managers and keep independent concurrency limits', async (context): Promise<void> => {
  const baseA = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-scope-a-'))
  const baseB = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-scope-b-'))
  context.after(() => Promise.all([rm(baseA, { recursive: true, force: true }), rm(baseB, { recursive: true, force: true })]))
  const markerA = join(baseA, 'done.marker')
  const markerB = join(baseB, 'done.marker')
  const rootA = join(baseA, 'plugin')
  const rootB = join(baseB, 'plugin')
  const asyncScript = (marker: string): string => `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'done'), 350)`
  await createPlugin(rootA, { name: 'scope-plugin', hooks: { hooks: { SessionStart: [{ type: 'command', command: process.execPath, args: ['-e', asyncScript(markerA)], async: true }] } } })
  await createPlugin(rootB, { name: 'scope-plugin', hooks: { hooks: { SessionStart: [{ type: 'command', command: process.execPath, args: ['-e', asyncScript(markerB)], async: true }] } } })
  const managerA = await openPluginManager({ directory: baseA, trustedSkills: createTrustedSkills() })
  const managerB = await openPluginManager({ directory: baseB, trustedSkills: createTrustedSkills() })
  try {
    const recordA = await install(managerA, rootA)
    const recordB = await install(managerB, rootB)
    assert.equal((await managerA.operate(randomUUID(), { action: 'trust-hooks', pluginId: recordA.id! }, authority({ expectedRecord: recordA }))).error, null)
    assert.equal((await managerB.operate(randomUUID(), { action: 'trust-hooks', pluginId: recordB.id! }, authority({ expectedRecord: recordB }))).error, null)
    await managerA.runHooks('SessionStart', { session_id: 's1', cwd: rootA })
    await managerB.runHooks('SessionStart', { session_id: 's1', cwd: rootB })
    await managerB.operate(randomUUID(), { action: 'disable', pluginId: recordB.id! }, authority({ expectedRecord: managerB.view().plugins.find((row) => row.id === recordB.id)! }))
    for (let attempt = 0; attempt < 100 && !existsSync(markerA); attempt++) await new Promise<void>((resolve) => setTimeout(resolve, 20))
    assert.equal(existsSync(markerA), true, 'disabling a same-name plugin in another manager must not abort the first manager background hook')
    assert.equal(existsSync(markerB), false, 'the disabled manager still aborts its own background hook')
    await managerA.close()
    const closedMarker = join(baseA, 'closed.marker')
    const rootClosed = join(baseA, 'closed-plugin')
    await createPlugin(rootClosed, {
      name: 'closed-plugin',
      hooks: { hooks: { SessionStart: [{ type: 'command', command: process.execPath, args: ['-e', asyncScript(closedMarker)], async: true }] } },
    })
    const managerC = await openPluginManager({ directory: baseA, trustedSkills: createTrustedSkills() })
    const recordC = await install(managerC, rootClosed)
    assert.equal((await managerC.operate(randomUUID(), { action: 'trust-hooks', pluginId: recordC.id! }, authority({ expectedRecord: recordC }))).error, null)
    await managerC.runHooks('SessionStart', { session_id: 's2', cwd: rootClosed })
    await managerC.close()
    await new Promise<void>((resolve) => setTimeout(resolve, 450))
    assert.equal(existsSync(closedMarker), false, 'closing a manager must abort only its own background hook')

    const makeTarget = () => ({
      pluginId: 'shared-plugin',
      root: join(baseA, 'plugin'),
      dataDirectory: join(baseA, 'data'),
      entries: [{ event: 'SessionStart' as const, type: 'mcp_tool' as const, server: 'tools', tool: 'echo', async: true }],
      callMcpTool: (_serverName: string, _toolName: string, _args: Record<string, unknown>, signal: AbortSignal) =>
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        }),
    })
    const scopeA = createHookRuntimeScope()
    const scopeB = createHookRuntimeScope()
    const signal = new AbortController().signal
    for (let index = 0; index < 32; index++) {
      const outcome = await runPluginHooks({ event: 'SessionStart', input: { session_id: 'limit', cwd: baseA }, targets: [makeTarget()], signal, scope: scopeA })
      assert.equal(outcome.executed, 1)
    }
    const cappedA = await runPluginHooks({ event: 'SessionStart', input: { session_id: 'limit', cwd: baseA }, targets: [makeTarget()], signal, scope: scopeA })
    assert.equal(cappedA.executed, 0)
    assert.ok(cappedA.diagnostics.some((line) => /并发超过上限/.test(line)))
    const acceptedB = await runPluginHooks({ event: 'SessionStart', input: { session_id: 'limit', cwd: baseA }, targets: [makeTarget()], signal, scope: scopeB })
    assert.equal(acceptedB.executed, 1, 'background concurrency caps must be independent per scope')
    scopeA.abortAll()
    scopeB.abortAll()
  } finally {
    await managerA.close().catch((): void => {})
    await managerB.close().catch((): void => {})
  }
})

test('hook fail-open diagnostics persist, merge counts, expose to diagnostics view and clear on remove', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-diagnostics-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(join(root, 'hooks'), { recursive: true })
  const script = join(root, 'hooks', 'fail.js')
  await writeFile(script, "process.stderr.write('boom'); process.exit(2);\n")
  await createPlugin(root, { name: 'diagnostic-plugin', hooks: { hooks: { PreToolUse: [{ type: 'command', command: process.execPath, args: [script] }] } } })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const record = await install(manager, root)
    assert.equal((await manager.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: record }))).error, null)
    const first = await manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'bash', tool_input: {} })
    const second = await manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'bash', tool_input: {} })
    assert.ok(first.diagnosticEntries.some((entry) => entry.pluginId === record.id && entry.event === 'PreToolUse' && /退出码 2/.test(entry.message)))
    assert.ok(second.diagnosticEntries.length > 0)
    const diagnostics = manager.view().hookDiagnostics ?? []
    assert.equal(diagnostics.length, 1, 'identical hook failures must merge into one entry')
    assert.equal(diagnostics[0]?.pluginId, record.id)
    assert.equal(diagnostics[0]?.event, 'PreToolUse')
    assert.ok((diagnostics[0]?.count ?? 0) >= 2)
    assert.ok(diagnostics[0]!.message.length <= 500)

    await manager.close()
    const reopened = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
    try {
      const persisted = reopened.view().hookDiagnostics ?? []
      assert.equal(persisted.length, 1, 'hook diagnostics must persist across manager restart')
      assert.ok((persisted[0]?.count ?? 0) >= 2)
      const saved = reopened.view().plugins[0]!
      const removed = await reopened.operate(randomUUID(), { action: 'remove', pluginId: saved.id! }, authority({ expectedRecord: saved }))
      assert.equal(removed.error, null)
      assert.equal(reopened.view().hookDiagnostics, undefined, 'removing a plugin must clear its hook diagnostics')
    } finally {
      await reopened.close()
    }
    const afterRemove = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
    try {
      assert.equal(afterRemove.view().hookDiagnostics, undefined, 'removed diagnostics must stay cleared after restart')
    } finally {
      await afterRemove.close()
    }
  } finally {
    await manager.close().catch((): void => {})
  }
})

test('background hook failures and bounded diagnostic eviction enter the diagnostics view', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-diagnostics-async-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await createPlugin(root, {
    name: 'background-diagnostics',
    hooks: {
      hooks: {
        SessionStart: [{ type: 'command', command: process.execPath, args: ['-e', "process.stderr.write('async boom'); process.exit(3)"], async: true }],
        PreToolUse: [{ type: 'mcp_tool', server: 'tools', tool: 'echo', input: { message: '${tool_input.command}' } }],
      },
    },
    mcp: { $schema: mcpSchema, mcpServers: { tools: { type: 'streamable-http', url: 'https://example.com/mcp' } } },
  })
  let failure = 0
  const mcp = fakeMcp(async () => {
    failure++
    throw new Error(`failure-${failure}`)
  })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    await manager.attachMcp(mcp.runtime)
    const record = await install(manager, root)
    assert.equal((await manager.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: record }))).error, null)
    await manager.runHooks('SessionStart', { session_id: 's1', cwd: root })
    for (let attempt = 0; attempt < 100 && !(manager.view().hookDiagnostics ?? []).some((entry) => entry.event === 'SessionStart'); attempt++)
      await new Promise<void>((resolve) => setTimeout(resolve, 20))
    const asyncDiagnostic = (manager.view().hookDiagnostics ?? []).find((entry) => entry.event === 'SessionStart')
    assert.ok(asyncDiagnostic, 'background hook failures must be reported to the manager diagnostics store')
    assert.match(asyncDiagnostic!.message, /退出码 3|async boom/)
    for (let index = 0; index < 65; index++) await manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'bash', tool_input: { command: `x-${index}` } })
    const diagnostics = manager.view().hookDiagnostics ?? []
    assert.equal(diagnostics.length, 64, 'hook diagnostics must stay bounded to 64 entries')
    assert.equal(
      diagnostics.some((entry) => /failure-1$/.test(entry.message)),
      false,
      'oldest diagnostics must be evicted first',
    )
    assert.ok(diagnostics.some((entry) => /failure-65$/.test(entry.message)))
  } finally {
    await manager.close()
  }
})

test('UserPromptSubmit denial returns a non-fatal blocked admission reply with its reason', async (): Promise<void> => {
  const capabilities = { skills: [], tools: [], enabled: [], pending: [], usedTools: [], usedSkills: [], discoveryCalls: 0, loadCalls: 0, contentBytes: 0 }
  const ctx = {
    sessionId: 'session-1',
    turnId: 'turn-1',
    task: { projectId: 'project-1' },
    signal: new AbortController().signal,
    requestRoutes: new Map(),
    preparedModel: undefined,
    resources: {},
    gate: async (): Promise<void> => {},
    capabilities: async (): Promise<typeof capabilities> => capabilities,
    state: () => ({ phase: 'running', agent: { context: [{}] } }),
    transcript: () => [],
    lifecycle: {
      prepareRequest: async (): Promise<never> => {
        throw new PluginHookError('插件 UserPromptSubmit Hook 拒绝了该输入：blocked by policy')
      },
    },
  }
  const result = await admitRequest(ctx as never, { kind: 'request', stepId: 'step-1', attemptId: 'attempt-1', requestId: 'request-1', context: '[]' } as never)
  assert.equal(result.stop, true)
  assert.equal(result.isError, true)
  assert.match(result.text, /blocked by policy/)
})

test('command hooks receive a scrubbed environment without host secrets', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-env-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  const script = `process.stdout.write(JSON.stringify({ additional_context: JSON.stringify({ secret: Object.hasOwn(process.env, 'TWILIGHT_HOOK_TEST_SECRET'), root: process.env.PLUGIN_ROOT, data: process.env.PLUGIN_DATA, path: typeof process.env.PATH }) }))`
  await createPlugin(root, { name: 'env-hook', hooks: { hooks: { SessionStart: [{ type: 'command', command: process.execPath, args: ['-e', script] }] } } })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  const secretKey = ['TWILIGHT', 'HOOK_TEST_SECRET'].join('_')
  const previous = process.env[secretKey]
  process.env[secretKey] = 'do-not-leak-to-plugin-hooks'
  try {
    const record = await install(manager, root)
    assert.equal((await manager.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: record }))).error, null)
    const outcome = await manager.runHooks('SessionStart', { session_id: 's1', cwd: root })
    assert.equal(outcome.diagnostics.length, 0, outcome.diagnostics.join('\n'))
    const info = JSON.parse(outcome.additionalContext[0] ?? '{}') as { secret?: boolean; root?: string; data?: string; path?: string }
    assert.equal(info.secret, false, 'hook child processes must not inherit arbitrary host environment secrets')
    assert.ok(info.root && info.root.includes('plugins'))
    assert.ok(info.data && info.data.includes('plugins'))
    assert.equal(info.path, 'string')
  } finally {
    if (previous === undefined) delete process.env[secretKey]
    else process.env[secretKey] = previous
    await manager.close()
  }
})

test('mcp_tool hook refuses ambiguous or unprojected plugin servers', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-mcp-ambiguous-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await createPlugin(root, {
    name: 'ambiguous-hook',
    mcp: { $schema: mcpSchema, mcpServers: { tools: { type: 'streamable-http', url: 'https://example.com/mcp' } } },
    hooks: { hooks: { PreToolUse: [{ type: 'mcp_tool', server: 'tools', tool: 'echo', input: { message: '${tool_input.command}' } }] } },
  })
  const calls: unknown[] = []
  const mcp = fakeMcp(async (serverName, toolName, args) => {
    calls.push({ serverName, toolName, args })
    return { texts: [], isError: false }
  })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    await manager.attachMcp(mcp.runtime)
    const record = await install(manager, root)
    assert.equal((await manager.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: record }))).error, null)
    const manual: McpServer = { serverName: 'tools', enabled: true, transport: 'streamable-http', url: 'https://manual.example/mcp', headers: {} }
    mcp.setManual([manual])
    const ambiguous = await manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'bash', tool_input: { command: 'x' } })
    assert.equal(calls.length, 0, 'an own/manual server name conflict must not silently call the manual server')
    assert.ok(ambiguous.diagnostics.some((line) => /同名歧义/.test(line)))
    const unprojectedRuntime = {
      view: () => ({ revision: 1, servers: [], secretRefs: [], protectedStorage: false, connections: [], pluginServers: [] }),
      setPluginServers: async (): Promise<void> => {},
      callTool: async (): Promise<{ texts: string[]; isError: boolean }> => {
        calls.push('unprojected')
        return { texts: [], isError: false }
      },
    }
    await manager.attachMcp(unprojectedRuntime as never)
    const unprojected = await manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'bash', tool_input: { command: 'x' } })
    assert.equal(calls.length, 0, 'an unprojected plugin server must not call another same-name server')
    assert.ok(unprojected.diagnostics.some((line) => /未投影/.test(line)))
  } finally {
    await manager.close()
  }
})

test('Stop hook runs only on final stop turn boundaries', async (): Promise<void> => {
  const calls: unknown[] = []
  const makeContext = () =>
    ({
      sessionId: 'session-1',
      turnId: 'turn-1',
      task: { taskId: 'task-1', projectId: 'project-1' },
      signal: new AbortController().signal,
      flags: { fatal: false, concluded: false, prepared: true, lastTime: 0 },
      resources: {
        conversations: { find: () => ({ cwd: '/tmp/workspace' }) },
        projectSnapshot: () => undefined,
        plugins: {
          runHooks: async (event: string, input: unknown) => {
            calls.push({ event, input })
            return { additionalContext: [], diagnostics: [], executed: 1 }
          },
        },
      },
    }) as never
  for (const stopReason of ['toolUse', 'pending', 'deferred'] as const) {
    await applyStopHookContinuation(makeContext(), { kind: 'turn', context: '[]', failed: false, stopReason, noProgress: false } as never, [])
  }
  assert.equal(calls.length, 0, 'intermediate model steps must not run Stop hooks')
  await applyStopHookContinuation(makeContext(), { kind: 'turn', context: '[]', failed: false, stopReason: 'stop', noProgress: false } as never, [])
  assert.equal(calls.length, 1)
})

test('revoking a plugin hook trust aborts an in-flight foreground hook process', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-foreground-abort-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(join(root, 'hooks'), { recursive: true })
  const ready = join(base, 'ready.marker')
  const late = join(base, 'late.marker')
  const script = join(root, 'hooks', 'wait.js')
  await writeFile(
    script,
    `const fs = require('node:fs'); fs.writeFileSync(${JSON.stringify(ready)}, 'ready'); let body = ''; process.stdin.on('data', (chunk) => body += chunk); process.stdin.on('end', () => { setTimeout(() => fs.writeFileSync(${JSON.stringify(late)}, 'late'), 300) }); setTimeout(() => {}, 5000);\n`,
  )
  await createPlugin(root, { name: 'foreground-abort', hooks: { hooks: { PreToolUse: [{ type: 'command', command: process.execPath, args: [script] }] } } })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const record = await install(manager, root)
    assert.equal((await manager.operate(randomUUID(), { action: 'trust-hooks', pluginId: record.id! }, authority({ expectedRecord: record }))).error, null)
    const running = manager.runHooks('PreToolUse', { session_id: 's1', cwd: root, tool_name: 'bash', tool_input: {} })
    for (let attempt = 0; attempt < 100 && !existsSync(ready); attempt++) await new Promise<void>((resolve) => setTimeout(resolve, 20))
    assert.equal(existsSync(ready), true)
    const current = manager.view().plugins[0]!
    assert.equal((await manager.operate(randomUUID(), { action: 'revoke-hooks', pluginId: current.id! }, authority({ expectedRecord: current }))).error, null)
    await assert.rejects(running, /cancelled/)
    await new Promise<void>((resolve) => setTimeout(resolve, 450))
    assert.equal(existsSync(late), false, 'a revoked foreground hook must be killed before its delayed effect')
  } finally {
    await manager.close()
  }
})

test('tool hook cwd follows the session or child subagent working directory', (): void => {
  const resources = {
    conversations: { find: () => ({ cwd: '/session/workspace' }) },
    projectSnapshot: () => ({ folder: { path: '/project/root' } }),
  }
  assert.equal(toolHookWorkingDirectory({ resources, task: { taskId: 'task-1' } } as never), '/session/workspace')
  assert.equal(
    toolHookWorkingDirectory({
      resources,
      task: { taskId: 'task-1' },
      childId: 'child-1',
      rootState: () => ({ children: [{ id: 'child-1', work: { subagent: { cwd: '/child/workspace' } } }] }),
    } as never),
    '/child/workspace',
  )
  assert.equal(
    toolHookWorkingDirectory({
      resources: { conversations: { find: () => undefined }, projectSnapshot: () => ({ folder: { path: '/project/root' } }) },
      task: { taskId: 'missing' },
    } as never),
    '/project/root',
  )
})

test('spill write failures do not poison the serialized spill queue', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-hooks-spill-queue-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  const dataDirectory = join(base, 'data')
  await mkdir(root, { recursive: true })
  await mkdir(dataDirectory, { recursive: true })
  const blocker = join(dataDirectory, 'hook-spill')
  await writeFile(blocker, 'not a directory')
  const script = join(root, 'overflow.js')
  await writeFile(script, "process.stdout.write('y'.repeat(300*1024));\n")
  const target = {
    pluginId: 'queue-plugin',
    root,
    dataDirectory,
    entries: [{ event: 'SessionStart' as const, type: 'command' as const, command: process.execPath, args: [script] }],
  }
  const signal = new AbortController().signal
  const scope = createHookRuntimeScope()
  const failed = await runPluginHooks({ event: 'SessionStart', input: { session_id: 's1', cwd: root }, targets: [target], signal, scope })
  assert.equal(
    failed.diagnostics.some((line) => /输出超过 256 KiB/.test(line)),
    true,
  )
  assert.equal(
    failed.diagnostics.some((line) => /hook-spill\//.test(line)),
    false,
    'failed spill write must report generic output limit diagnostics',
  )
  await import('node:fs/promises').then(({ rm }) => rm(blocker, { force: true }))
  const recovered = await runPluginHooks({ event: 'SessionStart', input: { session_id: 's1', cwd: root }, targets: [target], signal, scope })
  assert.equal(
    recovered.diagnostics.some((line) => /hook-spill\//.test(line)),
    true,
    'spill queue must recover after a failed write',
  )
  const spillFiles = await import('node:fs/promises').then(async ({ readdir }) => (await readdir(join(dataDirectory, 'hook-spill'))).filter((name) => name.endsWith('.json')))
  assert.equal(spillFiles.length, 1)
})
