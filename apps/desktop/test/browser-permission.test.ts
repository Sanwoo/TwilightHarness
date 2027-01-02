import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createBuiltinPlugins } from '../src/app/plugin-runtime.ts'
import { createBrowserImporter } from '../src/capabilities/browser/browser-import.ts'
import { openDesktopBrowser } from '../src/capabilities/browser/browser-desktop-open.ts'
import { brokerPermissions } from '../src/execution/agent/pi-broker-authority.ts'
import { allowedTools, initialCapabilities } from '../src/execution/agent/pi-capabilities.ts'
import { openInboxProfile } from './fixtures/inbox.ts'
import { createTestProject } from './fixtures/projects.ts'

test('browser capability follows the builtin general plugin and global setting without project switches', async (t): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-browser-permission-'))
  const opened = await openInboxProfile(directory)
  t.after(async () => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources } = opened
  const { project } = await createTestProject(resources, directory, 'Browser')
  assert.deepEqual(project.permissions, { fileAccess: true })

  const plugins = createBuiltinPlugins()
  assert.ok(allowedTools('main', false, plugins.registry).includes('browser'))
  assert.ok(initialCapabilities('main', false, plugins.trustedSkills, plugins.registry).tools.some((tool): boolean => tool.name === 'browser'))

  const readSetting = (): { revision: number; value: boolean } => resources.builtin.readSetting(resources, 'browser') as { revision: number; value: boolean }
  assert.equal(readSetting().value, false)
  await resources.builtin.writeSetting(resources, 'browser', readSetting().revision, true)
  assert.equal(resources.executionSettings().settings.browserEnabled, true)

  const task = { projectId: project.id, authorization: { fileAccess: true } } as never
  const brokerContext = {
    resources,
    task,
    initialChild: undefined,
    browserFactory: async () => {
      throw new Error('Browser launch is not part of this authority check')
    },
  } as unknown as Parameters<typeof brokerPermissions>[0]
  assert.deepEqual(brokerPermissions(brokerContext), { file: true, browser: true })

  const deniedTaskContext = { ...brokerContext, task: { projectId: project.id, authorization: { fileAccess: false } } } as unknown as Parameters<typeof brokerPermissions>[0]
  assert.deepEqual(brokerPermissions(deniedTaskContext), { file: false, browser: false })

  const deniedChildContext = {
    ...brokerContext,
    task: { projectId: project.id, authorization: { fileAccess: true } },
    initialChild: { work: { subagent: { authorization: { fileAccess: false } } } },
  } as unknown as Parameters<typeof brokerPermissions>[0]
  assert.deepEqual(brokerPermissions(deniedChildContext), { file: false, browser: false })

  await resources.permissions({ ...resources.scope, projectId: project.id, expectedRevision: resources.revision(), permissions: { fileAccess: false } })
  assert.deepEqual(brokerPermissions(brokerContext), { file: false, browser: false })

  await resources.permissions({ ...resources.scope, projectId: project.id, expectedRevision: resources.revision(), permissions: { fileAccess: true } })
  await resources.builtin.writeSetting(resources, 'browser', readSetting().revision, false)
  assert.deepEqual(brokerPermissions(brokerContext), { file: true, browser: false })
})

test('browser session guard enforces project and task/child file access', async (): Promise<void> => {
  const baseTask = {
    taskId: 'task-1',
    projectId: 'project-1',
    version: 1,
    attempt: 1,
    generation: 'generation',
    owner_device_id: 'device',
    phase: 'running',
    authorization: { fileAccess: true },
    children: [],
  }
  const childTask = {
    ...baseTask,
    children: [{ id: 'child-1', phase: 'running', version: 1, attempt: 1, work: { subagent: { authorization: { fileAccess: false } }, agent: { sessionId: 'child-session' } } }],
  }
  let projectFileAccess = false
  let currentTask: Record<string, unknown> = { ...baseTask }
  const resources = {
    scope: { scopeId: 'scope', generation: 'generation' },
    readTask: () => currentTask,
    projectSnapshot: () => ({ permissions: { fileAccess: projectFileAccess }, grants: [], files: [] }),
    executionSettings: () => ({ revision: 1, settings: { browserEnabled: true } }),
    conversations: { find: () => undefined },
  } as never
  const runtime = { owners: new Map(), openings: new Map(), menuChanged: (): void => {} } as never
  const open = (childId?: string) => openDesktopBrowser(runtime, resources, currentTask as never, childId, async (): Promise<void> => {}, new AbortController().signal)

  await assert.rejects(open(), /Browser owner or local permission changed/)
  projectFileAccess = true
  currentTask = { ...baseTask, authorization: { fileAccess: false } }
  await assert.rejects(open(), /Browser owner or local permission changed/)
  projectFileAccess = false
  currentTask = { ...baseTask }
  await assert.rejects(open(), /Browser owner or local permission changed/)
  projectFileAccess = true
  currentTask = childTask
  await assert.rejects(open('child-1'), /Browser owner or local permission changed/)
})

test('browser download import enforces project and task/child file access', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-browser-import-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const bytes = Buffer.from('download body')
  const input = { name: 'download.txt', source: 'https://example.com/download.txt', bytes, hash: createHash('sha256').update(bytes).digest('hex') }
  const baseTask = {
    taskId: 'task-1',
    projectId: 'project-1',
    version: 1,
    attempt: 1,
    generation: 'generation',
    owner_device_id: 'device',
    phase: 'running',
    authorization: { fileAccess: true },
    children: [],
  }
  let projectFileAccess = true
  let liveTask: Record<string, unknown> = { ...baseTask }
  const importer = createBrowserImporter({
    verify: (): void => {},
    readTask: () => liveTask,
    readProject: () => ({ permissions: { fileAccess: projectFileAccess } }),
    workspace: {
      cwd: () => directory,
      authorizePath: (): void => {},
      file: () => ({ id: 'download-file' }) as never,
    },
    conversations: { find: () => ({ id: 'session-1' }) },
  } as never)
  const accept = (task: Record<string, unknown>, childId?: string) => importer(task as never, input, childId, new AbortController().signal)

  projectFileAccess = false
  await assert.rejects(accept(baseTask), /Browser download authorization changed/)
  projectFileAccess = true
  liveTask = { ...baseTask, authorization: { fileAccess: false } }
  await assert.rejects(accept(liveTask), /Browser download authorization changed/)
  liveTask = {
    ...baseTask,
    children: [{ id: 'child-1', phase: 'running', version: 1, attempt: 1, work: { subagent: { authorization: { fileAccess: false } }, agent: { sessionId: 'child-session' } } }],
  }
  await assert.rejects(accept(liveTask, 'child-1'), /Browser download authorization changed/)

  liveTask = { ...baseTask }
  const downloaded = await accept(liveTask)
  assert.equal(downloaded.id, 'download-file')
  assert.equal(downloaded.name, 'download.txt')
  assert.equal(await readFile(downloaded.path, 'utf8'), 'download body')
})
