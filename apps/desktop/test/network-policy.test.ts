import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { ProcessLaunch, ProcessResult } from '@workspace/shared/capabilities'
import type { ManagedProcess, ProcessHost } from '../src/platform/process/process-host.ts'
import { createScheduleGuarded, setApprovalPolicyGuarded, setProjectNetworkAllowlistGuarded, updateScheduleGuarded } from '../src/app/privileged-actions/index.ts'
import { createWorkflowHost } from '../src/automation/workflows/workflow-host.ts'
import { operationApprovals } from '../src/execution/approvals/operation-approvals.ts'
import { networkAllowlistConfirmation, requiresNetworkAllowlistConfirmation } from '../src/kernel/policy/execution.ts'
import { initializeProfile } from '../src/profile/directory.ts'
import { createWorkspaceFiles } from '../src/resources/workspace/workspace-tools.ts'
import { collectBackup } from '../src/storage/local-backup-collect.ts'
import { snapshotEnvelope } from '../src/storage/envelope.ts'
import { parseProjectsState } from '../src/storage/profile-storage-schema.ts'
import { newLocalProject, projectSnapshot } from '../src/storage/project-state.ts'
import { createTrustedRecorder } from './fixtures/authorization.ts'
import { createPiFixture } from './fixtures/pi.ts'
import { openInboxProfile } from './fixtures/inbox.ts'
import { createTestProject } from './fixtures/projects.ts'
import { openScheduleProfileFixture } from './fixtures/schedule-profile.ts'
import { scheduleBaseNow } from './fixtures/schedule-service.ts'

const settle = async (check: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.fail('operation did not settle')
}

const openProfileFixture = async (context: TestContext) => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-network-policy-'))
  const opened = await openInboxProfile(directory)
  context.after(async () => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const controller = { use: async <T>(operation: (value: typeof opened.resources) => T | Promise<T>): Promise<T> => operation(opened.resources) } as never
  return { directory, ...opened, controller }
}

const createFakeProcessHost = () => {
  const starts: { launch: ProcessLaunch; signal: AbortSignal }[] = []
  const result: ProcessResult = {
    id: 'network-host',
    pid: 1,
    status: 'completed',
    runner: 'unrestricted',
    enforcement: 'none',
    exitCode: 0,
    signal: null,
    error: null,
    cancellationReason: null,
    stdout: 'ok',
    stderr: '',
    truncated: false,
  }
  const host: ProcessHost = {
    start: async (launch, signal, _rpc, guard) => {
      starts.push({ launch, signal })
      guard?.()
      const handle: ManagedProcess = {
        id: 'network-host',
        result: Promise.resolve(result),
        read: () => ({ cursor: 0, truncated: false, chunks: [] }),
        input: (): void => {},
        end: (): void => {},
        cancel: async (): Promise<ProcessResult> => ({ ...result, status: 'cancelled', exitCode: null }),
        revokeTools: async (): Promise<void> => {},
        release: async (): Promise<void> => {},
      }
      return handle
    },
    startNode: async () => {
      throw new Error('startNode unused')
    },
    support: async () => ({
      platform: process.platform,
      arch: process.arch,
      runner: 'unrestricted',
      enforcement: 'none',
      available: true,
      missing: [],
      shells: { bash: true, pwsh: true, pty: false },
      boundary: '',
    }),
    close: async (): Promise<void> => {},
  }
  return { host, starts }
}

test('network allowlist confirmation covers expansion semantics, project/task/session context and main-owned boundaries', () => {
  assert.equal(requiresNetworkAllowlistConfirmation(['api.example.com'], ['api.example.com']), false)
  assert.equal(requiresNetworkAllowlistConfirmation(['api.example.com'], ['API.example.com']), false)
  assert.equal(requiresNetworkAllowlistConfirmation(['api.example.com'], []), false)
  assert.equal(requiresNetworkAllowlistConfirmation(['api.example.com'], ['api.example.com', 'cdn.example.com']), true)
  assert.equal(requiresNetworkAllowlistConfirmation([], ['api.example.com']), true)

  const request = networkAllowlistConfirmation({
    scope: 'session',
    project: { id: 'project-1', name: 'Demo\nProject' },
    taskId: 'task-1',
    conversationId: 'conversation-1',
    sessionId: 'session-1',
    previous: ['api.example.com'],
    next: ['api.example.com', 'cdn.example.com'],
    policyChange: { previous: 'ask', next: 'never' },
  })
  assert.equal(request.kind, 'network-allowlist')
  assert.equal(request.title, '扩大任务网络白名单')
  assert.equal(request.confirmLabel, '确认扩大网络访问')
  for (const expected of [
    'Demo\\nProject',
    'project-1',
    '任务：task-1',
    '会话：conversation-1',
    '执行会话：session-1',
    '审批策略：ask → never',
    '原网络白名单：api.example.com',
    '新网络白名单：api.example.com、cdn.example.com',
    '受限模式默认断网',
    '项目内文件',
    '主进程',
    '扩大网络访问范围',
  ]) {
    assert.ok(request.detail.includes(expected), `confirmation missing: ${expected}`)
  }
})

test('project state requires explicit networkAllowlist and rejects legacy snapshots and backups', async (context) => {
  const legacy = { revision: 1, sequence: 1, projects: [{ id: 'p', name: 'Legacy', permissions: { fileAccess: false }, grants: [], files: [] }] }
  assert.throws(() => parseProjectsState(legacy), /Invalid request/)
  assert.deepEqual(newLocalProject('Fresh', 'fresh').networkAllowlist, [])
  const withAllowlist = parseProjectsState({
    ...legacy,
    projects: [{ ...legacy.projects[0]!, networkAllowlist: ['api.example.com'] }],
  })
  assert.deepEqual(withAllowlist.projects[0]!.networkAllowlist, ['api.example.com'])
  assert.deepEqual(projectSnapshot(withAllowlist.projects[0]!).networkAllowlist, ['api.example.com'])

  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-legacy-network-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const profileDirectory = initializeProfile(directory, { profileId: 'inbox', deviceId: 'device' })
  await writeFile(join(profileDirectory, 'projects.json'), JSON.stringify(snapshotEnvelope(2, legacy)))
  assert.throws(() => collectBackup(profileDirectory), /Invalid request/)
  await assert.rejects(openInboxProfile(directory), /Invalid request/)
})

test('setProjectNetworkAllowlistGuarded confirms expansion, normalizes, cancels processes and allows tightening silently', async (context) => {
  const f = await openProfileFixture(context)
  const { project } = await createTestProject(f.resources, f.directory, 'Network Project')
  assert.deepEqual(project.networkAllowlist, [])
  const cancelled: string[] = []
  f.resources.processes = {
    cancel: async (projectId: string): Promise<void> => {
      cancelled.push(projectId)
    },
  } as never
  let allow = false
  const { requests, trusted } = createTrustedRecorder(() => allow)
  const scope = () => ({ ...f.resources.scope, projectId: project.id, expectedRevision: f.resources.revision() })
  await assert.rejects(setProjectNetworkAllowlistGuarded(f.controller, trusted, { ...scope(), allowlist: ['API.example.com', 'api.example.com'] }), /操作已取消/)
  assert.equal(f.resources.projectSnapshot(project.id)?.networkAllowlist?.length, 0)
  assert.equal(requests.at(-1)?.kind, 'network-allowlist')
  const detail = requests.at(-1)?.detail ?? ''
  for (const expected of [project.name, project.id, '无（默认断网）', 'api.example.com', '受限模式默认断网', '项目内文件', '主进程']) {
    assert.ok(detail.includes(expected), `project confirmation missing: ${expected}`)
  }

  allow = true
  await setProjectNetworkAllowlistGuarded(f.controller, trusted, { ...scope(), allowlist: ['API.example.com', 'api.example.com', 'cdn.example.com'] })
  assert.deepEqual(f.resources.projectSnapshot(project.id)?.networkAllowlist, ['api.example.com', 'cdn.example.com'])
  assert.equal(cancelled.at(-1), project.id)
  const policy = f.resources.workspace.processPolicy(project.id, 'task-network', 'session-network')
  assert.deepEqual(policy.policy.networkAllowlist, ['api.example.com', 'cdn.example.com'])
  assert.ok((policy.policy.readDenyPaths?.length ?? 0) > 0)
  assert.equal(new Set(policy.policy.readDenyPaths).size, policy.policy.readDenyPaths?.length)

  const beforeTighten = requests.length
  await setProjectNetworkAllowlistGuarded(f.controller, trusted, { ...scope(), allowlist: ['API.example.com'] })
  assert.equal(requests.length, beforeTighten, 'tightening does not require confirmation')
  assert.deepEqual(f.resources.projectSnapshot(project.id)?.networkAllowlist, ['api.example.com'])

  const beforeInvalid = requests.length
  await assert.rejects(setProjectNetworkAllowlistGuarded(f.controller, trusted, { ...scope(), allowlist: ['https://evil.example.com'] }), /网络白名单/)
  assert.equal(requests.length, beforeInvalid)
  await assert.rejects(setProjectNetworkAllowlistGuarded(f.controller, trusted, { ...scope(), projectId: 'missing', allowlist: [] }), /项目不存在/)
})

test('workspace process policy includes normalized network allowlist and deduplicated read deny paths', async (context) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'TwilightHarness-workspace-policy-')))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const info = await stat(directory, { bigint: true })
  const project = newLocalProject('Workspace', 'project-workspace')
  project.permissions.fileAccess = true
  project.grants = [{ id: 'directory', name: 'Workspace', root: directory, active: true, device: String(info.dev), inode: String(info.ino) }]
  const baseHost = {
    project: () => project,
    cwd: () => directory,
    setCwd: async (): Promise<void> => {},
    preset: () => 'workspace-write' as const,
    artifact: (): never => {
      throw new Error('unused')
    },
    saveImage: async (): Promise<never> => {
      throw new Error('unused')
    },
    attachment: () => undefined,
  }
  const defaults = createWorkspaceFiles(baseHost).processPolicy(project.id, 'task-1', 'session-1')
  assert.deepEqual(defaults.policy.networkAllowlist, [])
  assert.deepEqual(defaults.policy.readDenyPaths, [])

  const workspace = createWorkspaceFiles({
    ...baseHost,
    networkAllowlist: () => ['API.example.com', 'api.example.com'],
    readDenyPaths: () => ['/secret/a', '/secret/a', '/secret/b'],
  })
  const policy = workspace.processPolicy(project.id, 'task-1', 'session-1')
  assert.deepEqual(policy.policy.networkAllowlist, ['api.example.com'])
  assert.deepEqual(policy.policy.readDenyPaths, ['/secret/a', '/secret/b'])
})

test('setApprovalPolicyGuarded confirms effective session allowlist expansion, allows tightening silently and preserves override', async () => {
  const fixture = await createPiFixture()
  const task = fixture.current()
  const conversationId = task.agent!.sessionId
  const base = fixture.resources.projectSnapshot(task.projectId)!
  const scopedResources = {
    ...fixture.resources,
    projectSnapshot: (id: string) => (id === task.projectId ? { ...base, networkAllowlist: ['base.example.com'] } : fixture.resources.projectSnapshot(id)),
    assertScope: (candidate: { scopeId: string; generation: string }): void => {
      if (candidate.scopeId !== fixture.resources.scope.scopeId || candidate.generation !== fixture.resources.scope.generation) throw new Error('Stale approval scope')
    },
  }
  const controller = { use: <T>(operation: (value: typeof scopedResources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(scopedResources)) } as never
  const approvals = operationApprovals(fixture.resources)
  await approvals.initialize(task, conversationId, false)
  const initial = approvals.policyForConversation(conversationId, conversationId)!
  let allow = false
  const { requests, trusted } = createTrustedRecorder(() => allow)
  const input = {
    ...fixture.resources.scope,
    projectId: task.projectId,
    conversationId,
    sessionId: conversationId,
    expectedPolicyId: initial.id,
    policy: 'ask' as const,
    networkAllowlist: ['base.example.com', 'api.example.com'],
  }
  await assert.rejects(setApprovalPolicyGuarded(controller, trusted, input), /操作已取消/)
  assert.equal(requests.at(-1)?.kind, 'network-allowlist')
  const detail = requests.at(-1)?.detail ?? ''
  for (const expected of ['base.example.com、api.example.com', '任务：', `会话：${conversationId}`, '受限模式默认断网', '项目内文件', '主进程']) {
    assert.ok(detail.includes(expected), `session confirmation missing: ${expected}`)
  }
  assert.equal(approvals.policy(task.taskId, conversationId)?.networkAllowlist, undefined)

  allow = true
  const expanded = await setApprovalPolicyGuarded(controller, trusted, input)
  assert.deepEqual(expanded.networkAllowlist, ['base.example.com', 'api.example.com'])
  assert.equal(approvals.policy(task.taskId, conversationId)?.networkAllowlist?.length, 2)

  const beforeTighten = requests.length
  const tightened = await setApprovalPolicyGuarded(controller, trusted, { ...input, expectedPolicyId: expanded.id, networkAllowlist: ['api.example.com'] })
  assert.equal(requests.length, beforeTighten)
  assert.deepEqual(tightened.networkAllowlist, ['api.example.com'])

  allow = false
  const beforePolicyEscalation = requests.length
  const { networkAllowlist: _removedAllowlist, ...policyOnlyInput } = input
  await assert.rejects(setApprovalPolicyGuarded(controller, trusted, { ...policyOnlyInput, expectedPolicyId: tightened.id, policy: 'never' }), /操作已取消/)
  assert.equal(requests.length, beforePolicyEscalation + 1)
  assert.equal(requests.at(-1)?.kind, 'approval-policy', 'policy escalation keeps its own confirmation when allowlist is not expanded')
})

test('schedule command snapshots project allowlist, honors explicit override on run and binds confirmation drift', async (context) => {
  const fake = createFakeProcessHost()
  const f = await openScheduleProfileFixture(context, { processHost: fake.host })
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { requests, trusted } = createTrustedRecorder(() => true)
  await setProjectNetworkAllowlistGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    expectedRevision: f.resources.revision(),
    allowlist: ['api.example.com'],
  })

  const periodic = await createScheduleGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    target: { kind: 'command', timeoutSeconds: 20, permissionPreset: 'read-only' },
    request: { title: 'Network snapshot', prompt: 'echo net', every_seconds: 60 },
  })
  assert.match(requests.at(-1)?.detail ?? '', /网络白名单快照：api\.example\.com/)
  const stored = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === periodic.id)!
  assert.equal(stored.target.kind, 'command')
  assert.deepEqual(stored.target.networkAllowlist, ['api.example.com'])
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await settle(() => f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === periodic.id)?.runs.length === 1)
  assert.deepEqual(fake.starts.at(-1)!.launch.policy.networkAllowlist, ['api.example.com'])
  assert.ok((fake.starts.at(-1)!.launch.policy.readDenyPaths?.length ?? 0) > 0)

  await setProjectNetworkAllowlistGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    expectedRevision: f.resources.revision(),
    allowlist: ['api.example.com', 'cdn.example.com'],
  })
  f.setNow(scheduleBaseNow + 120_000)
  f.schedules.requestDrive()
  await settle(() => f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === periodic.id)?.runs.length === 2)
  assert.deepEqual(fake.starts.at(-1)!.launch.policy.networkAllowlist, ['api.example.com'], 'existing schedule keeps its creation snapshot')

  const explicit = await createScheduleGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    target: { kind: 'command', timeoutSeconds: 20, permissionPreset: 'read-only', networkAllowlist: ['127.0.0.1:8080'] },
    request: { title: 'Explicit network', prompt: 'echo explicit', after_seconds: 1 },
  })
  assert.match(requests.at(-1)?.detail ?? '', /网络白名单快照：127\.0\.0\.1:8080/)
  const explicitTask = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === explicit.id)!
  assert.equal(explicitTask.target.kind, 'command')
  assert.deepEqual(explicitTask.target.networkAllowlist, ['127.0.0.1:8080'])
  f.setNow(scheduleBaseNow + 121_000)
  f.schedules.requestDrive()
  await settle(() => f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === explicit.id)?.runs.length === 1)
  assert.deepEqual(fake.starts.at(-1)!.launch.policy.networkAllowlist, ['127.0.0.1:8080'], 'explicit allowlist replaces project snapshots')
})

test('schedule script update shows network allowlist diff and persists normalized target', async (context) => {
  const fake = createFakeProcessHost()
  const f = await openScheduleProfileFixture(context, { processHost: fake.host })
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { requests, trusted } = createTrustedRecorder(() => true)
  const created = await createScheduleGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    target: { kind: 'script', timeoutSeconds: 15, permissionPreset: 'workspace-write', networkAllowlist: ['CDN.example.com'] },
    request: { title: 'Script net', prompt: 'console.log("net")', every_seconds: 60 },
  })
  const stored = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  assert.equal(stored.target.kind, 'script')
  assert.deepEqual(stored.target.networkAllowlist, ['cdn.example.com'])
  await updateScheduleGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    request: {
      id: created.id,
      expected: { record: stored.record, target: stored.target },
      target: { kind: 'script', timeoutSeconds: 25, permissionPreset: 'workspace-write', networkAllowlist: ['cdn.example.com', 'new.example.com'] },
    },
  })
  const detail = requests.at(-1)?.detail ?? ''
  assert.match(detail, /网络白名单：cdn\.example\.com → cdn\.example\.com、new\.example\.com/)
  const updated = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  assert.equal(updated.target.kind, 'script')
  assert.deepEqual(updated.target.networkAllowlist, ['cdn.example.com', 'new.example.com'])
})

test('schedule new-session propagates execution policy allowlist to session policy and process policy', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { requests, trusted } = createTrustedRecorder(() => true)
  const created = await createScheduleGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    target: {
      kind: 'new-session',
      model: f.model,
      executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never', networkAllowlist: ['API.example.com'] },
    },
    request: { title: 'New session net', prompt: 'Check network', after_seconds: 5 },
  })
  assert.match(requests.at(-1)?.detail ?? '', /网络白名单快照：api\.example\.com/)
  const stored = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
  assert.equal(stored.target.kind, 'new-session')
  assert.deepEqual(stored.target.executionPolicy?.networkAllowlist, ['api.example.com'])
  f.setNow(scheduleBaseNow + 5_000)
  f.schedules.requestDrive()
  await settle(() => f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)?.runs.length === 1)
  const run = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!.runs[0]!
  assert.equal(run.status, 'launched')
  const conversation = f.resources.conversations.find(run.taskId!)!
  const fact = conversation.approvalPolicies?.findLast((row) => row.sessionId === conversation.id)
  assert.deepEqual(fact?.networkAllowlist, ['api.example.com'])
  const policy = f.resources.workspace.processPolicy(f.project.id, run.taskId!, conversation.id)
  assert.deepEqual(policy.policy.networkAllowlist, ['api.example.com'])
  assert.ok((policy.policy.readDenyPaths?.length ?? 0) > 0)
})

/** Deliberately build invalid legacy disk data without allowlists for schema-rejection tests. */
const stripLegacyAllowlist = (target: import('@workspace/shared/schedules').ScheduleTarget): unknown => {
  if (target.kind === 'command')
    return { kind: 'command' as const, ...(target.cwd !== undefined ? { cwd: target.cwd } : {}), timeoutSeconds: target.timeoutSeconds, permissionPreset: target.permissionPreset }
  if (target.kind === 'script') return { kind: 'script' as const, timeoutSeconds: target.timeoutSeconds, permissionPreset: target.permissionPreset }
  if (target.kind === 'new-session')
    return {
      kind: 'new-session' as const,
      model: target.model,
      route: target.route,
      ...(target.worktree ? { worktree: target.worktree } : {}),
      ...(target.executionPolicy ? { executionPolicy: { permissionPreset: target.executionPolicy.permissionPreset, approvalPolicy: target.executionPolicy.approvalPolicy } } : {}),
    }
  return target
}

const stripStoredAllowlist = async (f: Awaited<ReturnType<typeof openScheduleProfileFixture>>, id: string): Promise<void> => {
  await f.resources.scheduleStore.commit(
    f.resources.scheduleStore.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((task) => (task.record.id === id ? { ...task, target: stripLegacyAllowlist(task.target) as never } : task)),
    }),
  )
}

test('schedules with missing stored networkAllowlist are rejected instead of normalized or falling back to the project list', async (context) => {
  const fake = createFakeProcessHost()
  const f = await openScheduleProfileFixture(context, { processHost: fake.host })
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { trusted } = createTrustedRecorder(() => true)
  await setProjectNetworkAllowlistGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    expectedRevision: f.resources.revision(),
    allowlist: ['project.example.com'],
  })

  const command = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'command', timeoutSeconds: 20, permissionPreset: 'read-only' } },
    { title: 'Current command', prompt: 'echo current', every_seconds: 60 },
  )
  const script = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'script', timeoutSeconds: 15, permissionPreset: 'workspace-write' } },
    { title: 'Current script', prompt: 'console.log(1)', after_seconds: 3600 },
  )
  const newSession = await f.schedules.create(
    {
      projectId: f.project.id,
      target: {
        kind: 'new-session',
        model: f.model,
        route: f.route(),
        executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
      },
    },
    { title: 'Current session', prompt: 'Prompt', every_seconds: 60 },
  )
  for (const created of [command, script, newSession]) {
    const revisionBefore = f.resources.scheduleStore.revision()
    await assert.rejects(stripStoredAllowlist(f, created.id), /Invalid request/)
    assert.equal(f.resources.scheduleStore.revision(), revisionBefore)
    const stored = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === created.id)!
    assert.equal(stored.target.kind === 'session' ? undefined : stored.target.networkAllowlist.length, 0)
    if (stored.target.kind === 'new-session') assert.deepEqual(stored.target.executionPolicy?.networkAllowlist, [])
  }

  const run = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'command', timeoutSeconds: 20, permissionPreset: 'read-only' } },
    { title: 'Current run', prompt: 'echo current run', after_seconds: 3600 },
  )
  const completion = f.schedules.runNow({ projectId: f.project.id }, run.id)
  await settle(() => f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === run.id)?.runs.length === 1)
  assert.equal((await completion).status, 'launched')
  assert.deepEqual(fake.starts.at(-1)!.launch.policy.networkAllowlist, [], 'persisted empty snapshot does not inherit the project allowlist')
})

test('schedule updates without target confirm persisted empty snapshots instead of inheriting the project allowlist', async (context) => {
  const fake = createFakeProcessHost()
  const f = await openScheduleProfileFixture(context, { processHost: fake.host })
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { requests, trusted } = createTrustedRecorder(() => true)
  await setProjectNetworkAllowlistGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    expectedRevision: f.resources.revision(),
    allowlist: ['project.example.com'],
  })

  const command = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'command', timeoutSeconds: 20, permissionPreset: 'read-only' } },
    { title: 'No-target command', prompt: 'echo current', every_seconds: 60 },
  )
  const currentCommand = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === command.id)!
  await updateScheduleGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    request: { id: command.id, expected: { record: currentCommand.record, target: currentCommand.target }, prompt: 'echo updated' },
  })
  const commandDetail = requests.at(-1)?.detail ?? ''
  assert.match(commandDetail, /网络白名单快照：无（默认断网）/)
  assert.equal(commandDetail.includes('保存时绑定当前项目白名单'), false)
  assert.equal(commandDetail.includes('project.example.com'), false)
  const updatedCommand = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === command.id)!
  assert.equal(updatedCommand.target.kind, 'command')
  assert.deepEqual(updatedCommand.target.networkAllowlist, [])

  const script = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'script', timeoutSeconds: 15, permissionPreset: 'workspace-write' } },
    { title: 'No-target script', prompt: 'console.log(1)', every_seconds: 60 },
  )
  const currentScript = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === script.id)!
  await updateScheduleGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    request: { id: script.id, expected: { record: currentScript.record, target: currentScript.target }, prompt: 'console.log(2)' },
  })
  const scriptDetail = requests.at(-1)?.detail ?? ''
  assert.match(scriptDetail, /网络白名单快照：无（默认断网）/)
  assert.equal(scriptDetail.includes('保存时绑定当前项目白名单'), false)
  assert.equal(scriptDetail.includes('project.example.com'), false)
  const updatedScript = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === script.id)!
  assert.equal(updatedScript.target.kind, 'script')
  assert.deepEqual(updatedScript.target.networkAllowlist, [])

  const newSession = await f.schedules.create(
    {
      projectId: f.project.id,
      target: {
        kind: 'new-session',
        model: f.model,
        route: f.route(),
        executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
      },
    },
    { title: 'No-target session', prompt: 'Prompt', every_seconds: 60 },
  )
  const currentSession = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === newSession.id)!
  await updateScheduleGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    request: { id: newSession.id, expected: { record: currentSession.record, target: currentSession.target }, prompt: 'Updated prompt' },
  })
  const sessionDetail = requests.at(-1)?.detail ?? ''
  assert.match(sessionDetail, /网络白名单快照：无（默认断网）/)
  assert.equal(sessionDetail.includes('保存时绑定当前项目白名单'), false)
  assert.equal(sessionDetail.includes('project.example.com'), false)
  const updatedSession = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === newSession.id)!
  assert.equal(updatedSession.target.kind, 'new-session')
  assert.deepEqual(updatedSession.target.networkAllowlist, [])
  assert.deepEqual(updatedSession.target.kind === 'new-session' ? updatedSession.target.executionPolicy?.networkAllowlist : undefined, [])
})

test('guarded schedule create/update/group/event reject invalid allowlists as public Chinese errors before confirmation', async (context) => {
  const fake = createFakeProcessHost()
  const f = await openScheduleProfileFixture(context, { processHost: fake.host })
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { requests, trusted } = createTrustedRecorder(() => true)
  const { createScheduleEventTriggerGuarded, createScheduleGroupGuarded, updateScheduleEventTriggerGuarded, updateScheduleGroupGuarded } = await import('../src/app/privileged-actions/index.ts')
  const invalid = /networkAllowlist 必须是有效的域名或主机白名单列表/
  const before = requests.length
  await assert.rejects(
    createScheduleGuarded(controller, trusted, {
      ...f.resources.scope,
      projectId: f.project.id,
      target: { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only', networkAllowlist: ['https://evil.example.com'] },
      request: { title: 'Bad command', prompt: 'echo bad', every_seconds: 60 },
    }),
    invalid,
  )
  await assert.rejects(
    createScheduleGuarded(controller, trusted, {
      ...f.resources.scope,
      projectId: f.project.id,
      target: { kind: 'script', timeoutSeconds: 30, permissionPreset: 'read-only', networkAllowlist: ['*.com'] },
      request: { title: 'Bad script', prompt: 'console.log(1)', every_seconds: 60 },
    }),
    invalid,
  )
  await assert.rejects(
    createScheduleGuarded(controller, trusted, {
      ...f.resources.scope,
      projectId: f.project.id,
      target: { kind: 'new-session', model: f.model, executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never', networkAllowlist: ['https://evil.example.com'] } },
      request: { title: 'Bad session', prompt: 'Prompt', every_seconds: 60 },
    }),
    invalid,
  )

  const existing = await f.schedules.create(
    { projectId: f.project.id, target: { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only' } },
    { title: 'Existing command', prompt: 'echo existing', every_seconds: 60 },
  )
  const current = f.schedules.list({ projectId: f.project.id }).tasks.find((task) => task.record.id === existing.id)!
  await assert.rejects(
    updateScheduleGuarded(controller, trusted, {
      ...f.resources.scope,
      projectId: f.project.id,
      request: {
        id: existing.id,
        expected: { record: current.record, target: current.target },
        target: { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only', networkAllowlist: ['*.com'] },
      },
    }),
    invalid,
  )

  const second = (await createTestProject(f.resources, f.directory, 'InvalidGroupProject')).project
  await f.resources.permissions({
    ...f.resources.scope,
    projectId: second.id,
    expectedRevision: f.resources.revision(),
    permissions: { fileAccess: true },
  })
  await assert.rejects(
    createScheduleGroupGuarded(controller, trusted, {
      ...f.resources.scope,
      projectIds: [f.project.id, second.id],
      target: { kind: 'new-session', model: f.model, networkAllowlist: ['https://evil.example.com'] },
      request: { title: 'Bad group', prompt: 'Prompt', every_seconds: 60 },
    }),
    invalid,
  )
  const group = await f.schedules.createGroup({
    projectIds: [f.project.id, second.id],
    target: { kind: 'new-session', model: f.model, route: f.route() },
    request: { title: 'Valid group', prompt: 'Prompt', every_seconds: 60 },
  })
  const groupTasks = group.tasks.filter((task) => task.groupId)
  const groupId = groupTasks[0]!.groupId!
  const source = groupTasks.find((task) => task.projectId === f.project.id)!
  await assert.rejects(
    updateScheduleGroupGuarded(controller, trusted, {
      ...f.resources.scope,
      sourceProjectId: f.project.id,
      groupId,
      request: {
        id: source.record.id,
        expected: { record: source.record, target: source.target },
        target: { kind: 'new-session', model: f.model, networkAllowlist: ['*.com'] },
      },
    }),
    invalid,
  )

  f.resources.mcp = {
    view: () => ({ revision: 1, servers: [{ serverName: 'mcp-a', enabled: true }] }),
    pluginServers: () => [],
    onNotification: () => () => {},
  } as never
  await assert.rejects(
    createScheduleEventTriggerGuarded(controller, trusted, {
      ...f.resources.scope,
      projectId: f.project.id,
      target: { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only', networkAllowlist: ['https://evil.example.com'] },
      title: 'Bad event',
      prompt: 'echo bad',
      serverName: 'mcp-a',
      method: 'notifications/bad',
    }),
    invalid,
  )
  const trigger = await f.schedules.createEventTrigger({
    projectId: f.project.id,
    target: { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only' },
    title: 'Valid event',
    prompt: 'echo valid',
    serverName: 'mcp-a',
    method: 'notifications/valid',
  })
  await assert.rejects(
    updateScheduleEventTriggerGuarded(controller, trusted, {
      ...f.resources.scope,
      projectId: f.project.id,
      id: trigger.id,
      target: { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only', networkAllowlist: ['*.com'] },
    }),
    invalid,
  )
  assert.equal(requests.length, before, 'invalid allowlists fail before any native confirmation')
})

test('running workflow is cancelled when the project network allowlist changes', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const { trusted } = createTrustedRecorder(() => true)
  const prepared = () => ({ selection: f.model, route: f.resources.models.resolve(f.model).model, binding: f.route(), chatDocument: null })
  const created = await f.controller.create(f.project.id, { mode: 'real', model: f.model, prompt: 'Workflow policy' }, undefined, undefined, undefined, prepared())
  const task = f.resources.findTask(created.taskId)!
  const sessionId = task.agent!.sessionId
  const conversation = f.resources.conversations.find(task.taskId)!
  await setProjectNetworkAllowlistGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    expectedRevision: f.resources.revision(),
    allowlist: ['api.example.com'],
  })
  const launches: ProcessLaunch[] = []
  const started = Promise.withResolvers<void>()
  const result = Promise.withResolvers<ProcessResult>()
  const cancelledResult = (reason: string): ProcessResult => ({
    id: 'workflow-policy-host',
    pid: 1,
    status: 'cancelled',
    runner: 'unrestricted',
    enforcement: 'none',
    exitCode: null,
    signal: null,
    error: null,
    cancellationReason: reason,
    stdout: '',
    stderr: '',
    truncated: false,
  })
  const host: ProcessHost = {
    start: async (launch, signal) => {
      launches.push(launch)
      const cancel = (reason: string): ProcessResult => {
        const value = cancelledResult(reason)
        result.resolve(value)
        return value
      }
      if (signal.aborted) cancel('aborted')
      else signal.addEventListener('abort', () => cancel('aborted'), { once: true })
      started.resolve()
      return {
        id: 'workflow-policy-host',
        result: result.promise,
        read: () => ({ cursor: 0, truncated: false, chunks: [] }),
        input: (): void => {},
        end: (): void => {},
        cancel: async (reason?: string) => cancel(reason ?? 'cancelled'),
        revokeTools: async (): Promise<void> => {},
        release: async (): Promise<void> => {},
      }
    },
    startNode: async () => {
      throw new Error('startNode unused')
    },
    support: async () => ({
      platform: process.platform,
      arch: process.arch,
      runner: 'unrestricted',
      enforcement: 'none',
      available: true,
      missing: [],
      shells: { bash: true, pwsh: true, pty: false },
      boundary: '',
    }),
    close: async (): Promise<void> => {},
  }
  f.resources.workflow = createWorkflowHost(f.resources, host)
  const pending = f.resources.workflow.execute(
    { meta: { name: 'Policy workflow', description: 'Cancel on network policy change' }, script: 'return 1' },
    { taskId: task.taskId, id: task.taskId, sessionId },
    { projectId: f.project.id, conversationId: conversation.id, taskId: task.taskId, taskVersion: task.version, toolId: 'workflow' },
    new AbortController().signal,
  )
  try {
    await started.promise
    const rejection = assert.rejects(pending, /白名单|CANCELLED|cancel/i)
    await setProjectNetworkAllowlistGuarded(controller, trusted, {
      ...f.resources.scope,
      projectId: f.project.id,
      expectedRevision: f.resources.revision(),
      allowlist: [],
    })
    await rejection
    assert.deepEqual(launches[0]!.policy.networkAllowlist, ['api.example.com'])
  } catch (error: unknown) {
    await pending.catch((): void => {})
    throw error
  }
})

test('schedule group confirms explicit allowlist or per-project inheritance', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const second = (await createTestProject(f.resources, f.directory, 'GroupNetwork')).project
  await f.resources.permissions({
    ...f.resources.scope,
    projectId: second.id,
    expectedRevision: f.resources.revision(),
    permissions: { fileAccess: true },
  })
  const { requests, trusted } = createTrustedRecorder(() => true)
  await setProjectNetworkAllowlistGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    expectedRevision: f.resources.revision(),
    allowlist: ['one.example.com'],
  })
  await setProjectNetworkAllowlistGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: second.id,
    expectedRevision: f.resources.revision(),
    allowlist: ['two.example.com'],
  })
  const { createScheduleGroupGuarded } = await import('../src/app/privileged-actions/index.ts')
  const group = await createScheduleGroupGuarded(controller, trusted, {
    ...f.resources.scope,
    projectIds: [f.project.id, second.id],
    target: { kind: 'new-session', model: f.model },
    request: { title: 'Group inherit', prompt: 'Group net', every_seconds: 60 },
  })
  const inheritDetail = requests.at(-1)?.detail ?? ''
  assert.match(inheritDetail, /保存时按各项目当前白名单快照/)
  assert.match(inheritDetail, /one\.example\.com/)
  assert.match(inheritDetail, /two\.example\.com/)
  const groupTasks = group.tasks.filter((task) => task.groupId)
  assert.equal(groupTasks.length, 2)
  assert.deepEqual(Object.fromEntries(groupTasks.map((task) => [task.projectId, task.target.kind === 'new-session' ? task.target.networkAllowlist : undefined])), {
    [f.project.id]: ['one.example.com'],
    [second.id]: ['two.example.com'],
  })
  // Widening a project later must not expand the already-created group snapshot.
  await setProjectNetworkAllowlistGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    expectedRevision: f.resources.revision(),
    allowlist: ['one.example.com', 'later.example.com'],
  })
  const refreshed = (await import('../src/app/privileged-actions/index.ts')).getScheduleGroupGuarded
  const unchanged = await refreshed(controller, { ...f.resources.scope, projectId: f.project.id, groupId: groupTasks[0]!.groupId! })
  assert.deepEqual(
    unchanged.tasks.find((task) => task.projectId === f.project.id)?.target.kind === 'new-session'
      ? (unchanged.tasks.find((task) => task.projectId === f.project.id)!.target as { networkAllowlist?: string[] }).networkAllowlist
      : undefined,
    ['one.example.com'],
  )

  const explicitGroup = await createScheduleGroupGuarded(controller, trusted, {
    ...f.resources.scope,
    projectIds: [f.project.id, second.id],
    target: { kind: 'new-session', model: f.model, networkAllowlist: ['shared.example.com'] },
    request: { title: 'Group explicit', prompt: 'Group explicit net', every_seconds: 60 },
  })
  const explicitDetail = requests.at(-1)?.detail ?? ''
  assert.match(explicitDetail, /网络白名单快照：shared\.example\.com/)
  const explicitTasks = explicitGroup.tasks.filter((task) => task.record.title === 'Group explicit')
  assert.equal(explicitTasks.length, 2)
  assert.ok(explicitTasks.every((task) => task.target.kind === 'new-session' && task.target.networkAllowlist?.[0] === 'shared.example.com'))
})

test('schedule group update applies explicit allowlists to every replica and preserves per-replica snapshots when omitted', async (context) => {
  const f = await openScheduleProfileFixture(context)
  const controller = { use: async <T>(operation: (value: typeof f.resources) => T | Promise<T>): Promise<T> => operation(f.resources) } as never
  const second = (await createTestProject(f.resources, f.directory, 'GroupUpdateNetwork')).project
  await f.resources.permissions({
    ...f.resources.scope,
    projectId: second.id,
    expectedRevision: f.resources.revision(),
    permissions: { fileAccess: true },
  })
  const { requests, trusted } = createTrustedRecorder(() => true)
  await setProjectNetworkAllowlistGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    expectedRevision: f.resources.revision(),
    allowlist: ['proj-a.example.com'],
  })
  await setProjectNetworkAllowlistGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: second.id,
    expectedRevision: f.resources.revision(),
    allowlist: ['proj-b.example.com'],
  })
  const { createScheduleGroupGuarded, updateScheduleGroupGuarded } = await import('../src/app/privileged-actions/index.ts')
  const created = await createScheduleGroupGuarded(controller, trusted, {
    ...f.resources.scope,
    projectIds: [f.project.id, second.id],
    target: { kind: 'new-session', model: f.model },
    request: { title: 'Group network update', prompt: 'Initial', every_seconds: 3600 },
  })
  const groupTasks = created.tasks.filter((task) => task.groupId)
  const groupId = groupTasks[0]!.groupId!
  const sourceTask = async () => {
    const list = await f.schedules.getGroup({ projectId: f.project.id, groupId })
    return list.tasks.find((task) => task.projectId === f.project.id)!
  }
  const allowlists = async () => {
    const list = await f.schedules.getGroup({ projectId: f.project.id, groupId })
    return Object.fromEntries(list.tasks.map((task) => [task.projectId, task.target.kind === 'new-session' ? task.target.networkAllowlist : undefined]))
  }
  const updateReplicas = async (values: Record<string, string[] | null>) => {
    await f.resources.scheduleStore.commit(
      f.resources.scheduleStore.revision(),
      () => {},
      (state) => ({
        ...state,
        revision: state.revision + 1,
        tasks: state.tasks.map((task) => {
          if (task.groupId !== groupId || task.target.kind !== 'new-session') return task
          const next = values[task.projectId]
          if (next === undefined) return task
          return { ...task, target: next === null ? (stripLegacyAllowlist(task.target) as never) : { ...task.target, networkAllowlist: next } }
        }),
      }),
    )
  }
  const update = async (request: Record<string, unknown>) => {
    const source = await sourceTask()
    return updateScheduleGroupGuarded(controller, trusted, {
      ...f.resources.scope,
      sourceProjectId: f.project.id,
      groupId,
      request: { id: source.record.id, expected: { record: source.record, target: source.target }, ...request } as never,
    })
  }

  await updateReplicas({ [f.project.id]: [], [second.id]: ['x.example.com'] })
  const tighten = await update({ target: { kind: 'new-session', model: f.model, networkAllowlist: [] } })
  const tightenDetail = requests.at(-1)?.detail ?? ''
  assert.match(tightenDetail, /各副本将统一为 无（默认断网）/)
  assert.equal(tightenDetail.includes('proj-a.example.com'), false)
  assert.equal(tightenDetail.includes('proj-b.example.com'), false)
  assert.deepEqual(await allowlists(), { [f.project.id]: [], [second.id]: [] })
  assert.ok(tighten.tasks.filter((task) => task.groupId === groupId).every((task) => task.target.kind === 'new-session' && task.target.networkAllowlist?.length === 0))

  await updateReplicas({ [f.project.id]: ['shared.example.com'], [second.id]: ['other.example.com'] })
  await update({ target: { kind: 'new-session', model: f.model, networkAllowlist: ['shared.example.com'] } })
  const sameAsSourceDetail = requests.at(-1)?.detail ?? ''
  assert.match(sameAsSourceDetail, /各副本将统一为 shared\.example\.com/)
  assert.deepEqual(await allowlists(), { [f.project.id]: ['shared.example.com'], [second.id]: ['shared.example.com'] })

  await updateReplicas({ [f.project.id]: ['a.example.com'], [second.id]: ['b.example.com'] })
  await update({ title: 'Title only preserves snapshots' })
  const preserveDetail = requests.at(-1)?.detail ?? ''
  assert.match(preserveDetail, /保留各副本现有网络白名单快照（不改变、不重算/)
  assert.equal(preserveDetail.includes('按各项目当前白名单快照'), false)
  assert.equal(preserveDetail.includes('proj-a.example.com'), false)
  assert.equal(preserveDetail.includes('proj-b.example.com'), false)
  assert.deepEqual(await allowlists(), { [f.project.id]: ['a.example.com'], [second.id]: ['b.example.com'] })

  await update({ title: 'Target without allowlist preserves snapshots', target: { kind: 'new-session', model: f.model } })
  assert.match(requests.at(-1)?.detail ?? '', /保留各副本现有网络白名单快照（不改变、不重算/)
  assert.deepEqual(await allowlists(), { [f.project.id]: ['a.example.com'], [second.id]: ['b.example.com'] })

  await assert.rejects(updateReplicas({ [second.id]: null }), /Invalid request/)
  await update({ title: 'Missing replica allowlist is rejected without changing snapshots' })
  assert.deepEqual(await allowlists(), { [f.project.id]: ['a.example.com'], [second.id]: ['b.example.com'] })

  await setProjectNetworkAllowlistGuarded(controller, trusted, {
    ...f.resources.scope,
    projectId: f.project.id,
    expectedRevision: f.resources.revision(),
    allowlist: ['a.example.com', 'later.example.com'],
  })
  await update({ title: 'Project widening does not affect snapshots' })
  assert.equal((requests.at(-1)?.detail ?? '').includes('later.example.com'), false)
  assert.deepEqual(await allowlists(), { [f.project.id]: ['a.example.com'], [second.id]: ['b.example.com'] })
})
