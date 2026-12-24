import { type ResourceScope, type WorkspaceChangesSummary } from '@workspace/shared/resources'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Protocol } from 'electron'
import { presentedResource } from '../src/resources/presented-files.ts'
import { createResourceReader } from '../src/resources/resource-reader.ts'
import { resourceOpenTarget, type ResourceResources } from '../src/resources/resource-service.ts'
import { createWorkspaceFiles } from '../src/resources/workspace/workspace-tools.ts'
import { newLocalProject } from '../src/storage/project-state.ts'
import { createPiFixture } from './fixtures/pi.ts'

test('HTML packages keep bounded relative assets, isolated CSP and per-access authorization', async (): Promise<void> => {
  const pi = await createPiFixture()
  const task = pi.current()
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'TwilightHarness-resource-reader-')))
  const files = {
    'page.html': Buffer.from('<!doctype html><link rel="stylesheet" href="style.css"><script src="script.js"></script><h1>Preview</h1>'),
    'style.css': Buffer.from('h1 { color: green }'),
    'script.js': Buffer.from('document.title = "Preview"'),
  }
  Object.entries(files).forEach(([name, bytes]) => writeFileSync(join(directory, name), bytes))
  const project = newLocalProject('Preview', task.projectId)
  const stat = statSync(directory, { bigint: true })
  project.permissions.fileAccess = true
  project.grants = [{ id: 'directory', name: 'Preview', root: directory, active: true, device: String(stat.dev), inode: String(stat.ino) }]
  const workspace = createWorkspaceFiles({
    project: () => project,
    cwd: () => directory,
    setCwd: async (): Promise<void> => {},
    preset: () => 'workspace-write',
    artifact: (projectId, bytes) => pi.resources.writeArtifact({ ...pi.resources.scope, projectId }, bytes),
    saveImage: async (): Promise<never> => {
      throw new Error('No image mutation')
    },
    attachment: () => undefined,
  })
  await pi.resources.updateTask(task.taskId, (saved) => ({
    ...saved,
    agent: {
      ...saved.agent!,
      presented: [
        {
          namespace: 'harness.deliverables',
          type: 'deliverables/presented',
          id: 'presented',
          sessionId: task.agent!.sessionId,
          turnId: 'turn',
          callId: 'call',
          files: Object.keys(files).map((name) => ({ path: join(directory, name) })),
        },
      ],
    },
  }))
  const resources: ResourceResources = {
    ...pi.resources,
    workspace,
    projectSnapshot: (id) => {
      const snapshot = pi.resources.projectSnapshot(id)
      return snapshot && { ...snapshot, permissions: project.permissions }
    },
  }
  const scope: ResourceScope = { ...resources.scope, projectId: task.projectId, taskId: task.taskId, conversationId: task.agent!.sessionId }
  let handler: Parameters<Protocol['handle']>[1] | undefined
  const released: string[] = []
  const reader = createResourceReader({
    use: async (operation) => operation(resources),
    runtime: {
      resolve: async (): Promise<never> => {
        throw new Error('HTML preview must not start an Office converter')
      },
    },
    protocol: {
      handle: (scheme, next): void => {
        assert.equal(scheme, 'twilight-preview')
        handler = next
      },
      unhandle: (): void => {
        handler = undefined
      },
    },
    onPreviewRelease: (url) => released.push(url),
  })
  const fetch = async (url: string): Promise<Response> => {
    assert.ok(handler)
    return handler(new Request(url))
  }
  const input = { ...scope, resource: presentedResource(scope.conversationId, join(directory, 'page.html')), requestId: 'html' }
  try {
    const content = await reader.read(input)
    assert.ok(content.kind === 'html')
    const openTarget = resourceOpenTarget(resources, scope, input.resource)
    assert.equal(openTarget.path, join(directory, 'page.html'))
    assert.match(openTarget.version, /^\d+:\d+:\d+:/)
    const prepared = {
      ...input,
      requestId: 'html-package',
      version: content.version,
      interactive: true,
      assets: [
        { kind: 'script' as const, reference: 'script.js' },
        { kind: 'stylesheet' as const, reference: 'style.css' },
      ],
    }
    const location = await reader.prepareHtml(prepared)
    const document = await fetch(location.url)
    assert.equal(document.status, 200)
    assert.match(document.headers.get('content-security-policy')!, /connect-src 'none'/)
    assert.match(document.headers.get('content-security-policy')!, /script-src 'unsafe-inline' twilight-preview:\/\//)
    const script = new URL('script.js', location.url).href
    assert.equal(await (await fetch(script)).text(), 'document.title = "Preview"')
    assert.equal((await fetch(script)).headers.get('content-type'), 'text/javascript; charset=utf-8')
    assert.equal(reader.hasPreview(location.url), true)
    assert.equal(reader.hasPreview(script), false, 'asset URLs must not open preview windows')
    await assert.rejects(reader.prepareHtml({ ...prepared, requestId: 'unsafe', assets: [{ kind: 'stylesheet', reference: '../outside.css' }] }), { code: 'FS_ACCESS_DENIED' })
    await assert.rejects(reader.prepareHtml({ ...prepared, requestId: 'static', interactive: false }), /HTML 仅允许/)
    const staticLocation = await reader.prepareHtml({ ...prepared, requestId: 'static', interactive: false, assets: [{ kind: 'stylesheet', reference: 'style.css' }] })
    assert.match((await fetch(staticLocation.url)).headers.get('content-security-policy')!, /script-src 'none'/)
    assert.deepEqual(reader.cancel({ ...scope, requestId: 'static' }), { cancelled: true })
    assert.deepEqual(released, [staticLocation.url])
    assert.equal((await fetch(staticLocation.url)).status, 404)
    assert.equal((await fetch(location.url)).status, 200)
    const releasedDocument = await reader.prepareHtml({ ...prepared, requestId: 'release-document', interactive: false, assets: [] })
    const variantUrl = releasedDocument.url.replace('twilight-preview:', 'TWILIGHT-PREVIEW:')
    assert.equal(reader.hasPreview(variantUrl), true)
    assert.equal(reader.releasePreview(variantUrl, true), true)
    assert.deepEqual(released, [staticLocation.url, releasedDocument.url], 'release callbacks use the canonical document URL')
    assert.equal((await fetch(releasedDocument.url)).status, 404)
    project.grants[0]!.active = false
    assert.equal((await fetch(script)).status, 403)
    assert.equal((await fetch(location.url)).status, 404)
    assert.ok(released.includes(location.url), 'authorization failure releases active preview windows')
    project.grants[0]!.active = true
    const resetDocument = await reader.prepareHtml({ ...prepared, requestId: 'reset-document', interactive: false, assets: [] })
    reader.reset()
    assert.equal(reader.hasPreview(resetDocument.url), false)
    assert.ok(released.includes(resetDocument.url))
    assert.equal((await fetch(resetDocument.url)).status, 404)

    let firstUse = true
    const late = Promise.withResolvers<ResourceResources>()
    const racingReleased: string[] = []
    let racingHandler: Parameters<Protocol['handle']>[1] | undefined
    const racing = createResourceReader({
      use: async (operation) => {
        if (firstUse) {
          firstUse = false
          return operation(await late.promise)
        }
        return operation(resources)
      },
      runtime: {
        resolve: async (): Promise<never> => {
          throw new Error('HTML preview must not start an Office converter')
        },
      },
      protocol: {
        handle: (_scheme, next): void => {
          racingHandler = next
        },
        unhandle: (): void => {
          racingHandler = undefined
        },
      },
      onPreviewRelease: (url) => racingReleased.push(url),
    })
    const racingInput = { ...prepared, requestId: 'reset-race', interactive: false, assets: [] }
    const stale = racing.prepareHtml(racingInput)
    racing.reset()
    const replacement = await racing.prepareHtml(racingInput)
    late.reject(new Error('late read failure'))
    await assert.rejects(stale, /late read failure/)
    assert.equal(racing.hasPreview(replacement.url), true)
    assert.deepEqual(racingReleased, [])
    assert.ok(racingHandler)
    assert.equal((await racingHandler(new Request(replacement.url))).status, 200)
    await racing.close()
  } finally {
    await reader.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('turn changes report unavailable permissions and reauthorize before publishing, rejecting forged sessions', async (): Promise<void> => {
  const pi = await createPiFixture()
  const task = pi.current()
  const index = { sessionId: task.agent!.sessionId, turnId: 'turn' }
  await pi.resources.updateTask(task.taskId, (saved) => ({
    ...saved,
    agent: { ...saved.agent!, workspaceChanges: index },
    authorization: { fileAccess: true, modelSend: false, browserAccess: false },
  }))
  let fileAccess = false
  const summary: WorkspaceChangesSummary = { ...index, cwd: '/workspace', coverage: 'file-tools', reason: '', files: [], total: 0, added: 0, deleted: 0 }
  const resources: ResourceResources = {
    ...pi.resources,
    projectSnapshot: (id) => {
      const project = pi.resources.projectSnapshot(id)
      return project && { ...project, permissions: { ...project.permissions, fileAccess } }
    },
    workspaceChanges: { summary: () => summary, diff: async () => undefined, disposeSession: async () => {}, dispose: async () => {} },
  }
  let uses = 0
  let revokeOnPublication = false
  const reader = createResourceReader({
    use: async (operation) => {
      if (revokeOnPublication && ++uses === 2) fileAccess = false
      return operation(resources)
    },
    runtime: {
      resolve: async (): Promise<never> => {
        throw new Error('No conversion required')
      },
    },
    protocol: { handle: () => {}, unhandle: () => {} },
  })
  const input = {
    ...resources.scope,
    projectId: task.projectId,
    taskId: task.taskId,
    conversationId: index.sessionId,
    resource: { kind: 'turn-changes' as const, sessionId: index.sessionId, id: index.turnId },
  }
  try {
    assert.equal((await reader.read(input)).kind, 'turn-changes-unavailable')
    fileAccess = true
    assert.equal((await reader.read(input)).kind, 'turn-changes')
    revokeOnPublication = true
    assert.equal((await reader.read(input)).kind, 'turn-changes-unavailable')
    revokeOnPublication = false
    fileAccess = true
    await assert.rejects(reader.read({ ...input, conversationId: 'another-session' }), /Conversation unavailable/)
    await assert.rejects(reader.read({ ...input, resource: { ...input.resource, sessionId: 'another-session' } }), /不属于当前会话/)
    await assert.rejects(reader.read({ ...input, resource: { ...input.resource, id: 'forged-turn' } }), /不属于当前会话/)
    await pi.resources.updateTask(task.taskId, (saved) => ({ ...saved, authorization: { ...saved.authorization!, fileAccess: false } }))
    assert.equal((await reader.read(input)).kind, 'turn-changes-unavailable')
  } finally {
    await reader.close()
  }
})
