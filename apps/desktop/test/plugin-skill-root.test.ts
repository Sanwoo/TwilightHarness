import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import sharp from 'sharp'
import type { ModelRoute } from '@workspace/shared/capabilities'
import { openPluginManager } from '../src/extensions/plugins/plugin-manager.ts'
import { createTrustedSkills } from '../src/extensions/skills/trusted-skills.ts'
import { createWorkspaceFiles } from '../src/resources/workspace/workspace-tools.ts'
import type { PluginOperationAuthority } from '../src/extensions/plugins/plugin-manager-types.ts'

const portableSchema = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'
const authority = (extra: Partial<PluginOperationAuthority> = {}): PluginOperationAuthority => ({
  signal: new AbortController().signal,
  guard: async (): Promise<void> => {},
  ...extra,
})
const skill = (name: string): string => `---\nname: ${name}\ndescription: Workspace root skill\nmetadata:\n  version: "1.0.0"\n---\n\nUse the ${name} instructions.\n`

test('enabled plugin package roots are readable read-only workspace targets and are revoked on disable', async (context): Promise<void> => {
  const base = realpathSync.native(await mkdtemp(join(tmpdir(), 'TwilightHarness-plugin-root-workspace-')))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  const workspaceDirectory = join(base, 'workspace')
  const secretPath = join(base, 'outside-secret.txt')
  await mkdir(join(root, 'skills', 'review', 'scripts'), { recursive: true })
  await mkdir(join(root, 'skills', 'review', 'assets'), { recursive: true })
  await mkdir(workspaceDirectory, { recursive: true })
  await writeFile(secretPath, 'outside secret')
  await writeFile(join(root, 'plugin.json'), JSON.stringify({ $schema: portableSchema, name: 'workspace-root-plugin', version: '1.0.0' }))
  await writeFile(join(root, 'skills', 'review', 'SKILL.md'), skill('review'))
  await writeFile(join(root, 'skills', 'review', 'scripts', 'check.sh'), '#!/bin/sh\necho ok\n')
  await writeFile(
    join(root, 'skills', 'review', 'assets', 'pixel.png'),
    await sharp({ create: { width: 4, height: 4, channels: 3, background: 'red' } })
      .png()
      .toBuffer(),
  )

  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  const workspaceStat = statSync(workspaceDirectory, { bigint: true })
  const project = {
    id: 'project-1',
    name: 'Project',
    draft: null,
    files: [],
    permissions: { fileAccess: true, modelSend: false, browserAccess: false },
    grants: [{ id: 'workspace', name: 'Workspace', root: workspaceDirectory, active: true, device: String(workspaceStat.dev), inode: String(workspaceStat.ino) }],
  } as never
  const workspace = createWorkspaceFiles({
    project: () => project,
    cwd: () => workspaceDirectory,
    setCwd: async (): Promise<void> => {},
    grantIds: () => undefined,
    preset: () => 'workspace-write',
    readableRoots: () => manager.readableRoots(),
    artifact: (_projectId, bytes) => ({ id: 'artifact-1', hash: 'b'.repeat(64), bytes: bytes.length }) as never,
    attachment: () => undefined,
    saveImage: async (_projectId, _target, bytes, mediaType) => ({ id: 'image-1', hash: 'a'.repeat(64), mediaType, width: 4, height: 4, bytes: bytes.length }) as never,
  })
  const bind = () =>
    workspace.bind({
      projectId: 'project-1',
      taskId: 'task-1',
      sessionId: 'session-1',
      signal: new AbortController().signal,
      authorized: () => true,
      model: () => ({ input: ['text', 'image'] }) as ModelRoute,
    })
  const run = async (name: 'read' | 'read_image' | 'glob' | 'grep', args: Record<string, unknown>) => {
    const binding = bind()
    await binding.authorize(name as never, args as never)
    return await binding.execute()
  }
  const failureCode = async (name: string, args: Record<string, unknown>): Promise<string> => {
    const binding = bind()
    try {
      await binding.authorize(name as never, args as never)
      await binding.execute()
      assert.fail(`${name} should have been rejected`)
    } catch (error: unknown) {
      assert.ok(error instanceof Error && 'code' in error, String(error))
      return String((error as { code?: unknown }).code)
    }
  }
  try {
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    const installed = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(installed.error, null)
    const record = manager.view().plugins[0]!
    const readable = manager.readableRoots()
    assert.equal(readable.length, 1)
    assert.equal(readable[0]?.pluginId, record.id)
    const pluginRoot = readable[0]!.root
    assert.ok(pluginRoot.includes(join('plugins', 'cache', 'local', 'workspace-root-plugin')))
    const scriptPath = join(pluginRoot, 'skills', 'review', 'scripts', 'check.sh')
    const pixelPath = join(pluginRoot, 'skills', 'review', 'assets', 'pixel.png')

    const read = (await run('read', { file_path: scriptPath })) as import('@workspace/shared/resources').WorkspaceReadResult
    assert.equal(read.target.readOnly, true)
    assert.equal(read.target.pluginId, record.id)
    assert.match(read.lines.map((line) => line.text).join('\n'), /echo ok/)

    const glob = (await run('glob', { pattern: '**/*.sh', path: pluginRoot })) as import('@workspace/shared/resources').WorkspaceSearchValue
    const globbed = glob.files.find((file) => file.path.replaceAll('\\', '/').endsWith('scripts/check.sh'))
    assert.ok(globbed, 'glob must find plugin root scripts')
    assert.equal(globbed!.target.readOnly, true)
    assert.equal(globbed!.target.pluginId, record.id)

    const grep = (await run('grep', { pattern: 'echo ok', path: pluginRoot })) as import('@workspace/shared/resources').WorkspaceSearchValue
    assert.equal(grep.matches.length, 1)
    assert.equal(grep.matches[0]?.target.readOnly, true)
    assert.match(grep.matches[0]?.text ?? '', /echo ok/)

    const image = (await run('read_image', { file_path: pixelPath })) as {
      target: import('@workspace/shared/resources').WorkspaceTarget
      image: { mediaType: string }
    }
    assert.equal(image.target.readOnly, true)
    assert.equal(image.image.mediaType, 'image/png')

    assert.equal(await failureCode('write', { file_path: join(pluginRoot, 'new-file.txt'), content: 'blocked' }), 'FS_READ_ONLY')
    assert.equal(await failureCode('edit', { file_path: scriptPath, old_string: 'echo ok', new_string: 'echo no' }), 'FS_READ_ONLY')
    const workspaceWrite = bind()
    const allowedPath = join(workspaceDirectory, 'allowed.txt')
    await workspaceWrite.authorize('write' as never, { file_path: allowedPath, content: 'allowed' } as never)
    await workspaceWrite.beforeExecute()
    await workspaceWrite.execute()
    assert.equal(await readFile(allowedPath, 'utf8'), 'allowed', 'normal workspace writes must remain available while plugin roots are read-only')

    await symlink(secretPath, join(pluginRoot, 'skills', 'review', 'scripts', 'escape.txt'))
    assert.equal(await failureCode('read', { file_path: join(pluginRoot, 'skills', 'review', 'scripts', 'escape.txt') }), 'FS_ACCESS_DENIED')
    await link(secretPath, join(pluginRoot, 'skills', 'review', 'scripts', 'hardlink.txt'))
    assert.equal(await failureCode('read', { file_path: join(pluginRoot, 'skills', 'review', 'scripts', 'hardlink.txt') }), 'FS_ACCESS_DENIED')

    const policy = workspace.processPolicy('project-1', 'task-1', 'session-1', pluginRoot)
    assert.equal(policy.cwd, pluginRoot)
    assert.equal(policy.policy.workspaceRoot, workspaceDirectory)
    assert.equal(policy.policy.additionalWritableRoots.includes(pluginRoot), false, 'plugin roots must never become writable process roots')
    assert.equal(workspace.processPolicy('project-1', 'task-1', 'session-1', join(pluginRoot, 'skills', 'review')).cwd, join(pluginRoot, 'skills', 'review'))

    const dataDirectory = join(base, 'plugins', 'data')
    if (existsSync(dataDirectory)) {
      const deniedData = await failureCode('read', { file_path: join(dataDirectory, 'not-open.txt') })
      assert.equal(deniedData, 'FS_ACCESS_DENIED')
    }
    try {
      workspace.file('project-1', 'task-1', 'session-1', scriptPath)
      assert.fail('present/resources workspace.file must not resolve read-only plugin roots')
    } catch (error: unknown) {
      assert.equal(error instanceof Error && 'code' in error ? (error as { code?: unknown }).code : undefined, 'FS_ACCESS_DENIED')
    }
    assert.ok(existsSync(scriptPath))

    const latest = manager.view().plugins[0]!
    const disabled = await manager.operate(randomUUID(), { action: 'disable', pluginId: latest.id! }, authority({ expectedRecord: latest }))
    assert.equal(disabled.error, null)
    assert.deepEqual(manager.readableRoots(), [])
    assert.equal(await failureCode('read', { file_path: scriptPath }), 'FS_ACCESS_DENIED', 'disabling a plugin immediately revokes its read-only root')
    assert.match(await readFile(scriptPath, 'utf8'), /echo ok/)
  } finally {
    await manager.close()
  }
})
