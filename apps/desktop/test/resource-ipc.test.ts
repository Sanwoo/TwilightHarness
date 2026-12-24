import { type ResourceScope, resourceMethods } from '@workspace/shared/resources'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { existsSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { presentedResource } from '../src/resources/presented-files.ts'
import type { TrustedConfirmation, TrustedConfirmationRequest } from '../src/kernel/policy/index.ts'
import { escapedText } from '../src/kernel/policy/shared.ts'
import type { ResourceResources } from '../src/resources/resource-service.ts'
import { createWorkspaceFiles } from '../src/resources/workspace/workspace-tools.ts'
import { newLocalProject } from '../src/storage/project-state.ts'
import { createPiFixture } from './fixtures/pi.ts'

type Handler = (event: unknown, ...args: unknown[]) => unknown
type RegisterResourceIpc = (controller: unknown, window: unknown, url: string, runtime: unknown, trusted: unknown) => () => Promise<void>

test('resource IPC clears preview documents and windows on renderer reload and crash', async (context): Promise<void> => {
  const pi = await createPiFixture()
  const task = pi.current()
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'TwilightHarness-resource-ipc-')))
  context.after(() => rmSync(directory, { recursive: true, force: true }))
  const page = join(directory, 'page.html')
  writeFileSync(page, '<!doctype html><h1>Preview</h1>')
  const openTarget = join(directory, 'run.txt')
  const failTarget = join(directory, 'fail.txt')
  const driftTarget = join(directory, 'drift.txt')
  writeFileSync(openTarget, 'opening this file is fine')
  writeFileSync(failTarget, 'opening this file fails')
  writeFileSync(driftTarget, 'deleted during confirmation')
  const bundleToolExecutionError: { create?: (code: string, message: string) => Error } = {}
  const project = newLocalProject('Preview', task.projectId)
  const info = statSync(directory, { bigint: true })
  project.permissions.fileAccess = true
  project.grants = [{ id: 'directory', name: 'Preview', root: directory, active: true, device: String(info.dev), inode: String(info.ino) }]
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
          files: [{ path: page }, { path: openTarget }, { path: failTarget }, { path: driftTarget }],
        },
      ],
    },
  }))
  const resources: ResourceResources = {
    ...pi.resources,
    workspace: {
      ...workspace,
      file: (projectId, taskId, sessionId, path) => {
        if (path !== driftTarget) return workspace.file(projectId, taskId, sessionId, path)
        if (!existsSync(driftTarget) && bundleToolExecutionError.create) throw bundleToolExecutionError.create('FS_NOT_FOUND', 'Source file was moved, deleted or does not exist')
        return { id: 'drift-target', grantId: 'directory', path, displayPath: path }
      },
    },
    projectSnapshot: (id) => {
      const snapshot = pi.resources.projectSnapshot(id)
      return snapshot && { ...snapshot, permissions: project.permissions }
    },
  }
  const scope: ResourceScope = { ...resources.scope, projectId: task.projectId, taskId: task.taskId, conversationId: task.agent!.sessionId }

  const handlers = new Map<string, Handler>()
  const ipcMain = {
    handle: (channel: string, listener: unknown): void => {
      handlers.set(channel, listener as Handler)
    },
    removeHandler: (channel: string): void => {
      handlers.delete(channel)
    },
  }
  const previewWindows: PreviewWindowStub[] = []
  class FakePreviewWindow implements PreviewWindowStub {
    destroyed = false
    closedEmitted = false
    deferClosed = false
    loadedUrl: string | undefined
    readonly options: unknown
    openHandler: ((details: { url: string }) => unknown) | undefined
    readonly listeners = new Map<string, ((...args: unknown[]) => void)[]>()
    readonly contentListeners = new Map<string, ((...args: unknown[]) => void)[]>()
    readonly sessionListeners = new Map<string, ((...args: unknown[]) => void)[]>()
    readonly webContents: {
      session: {
        on: (name: string, listener: (...args: unknown[]) => void) => void
        removeListener: (name: string, listener: (...args: unknown[]) => void) => void
      }
      setWindowOpenHandler: (handler: (details: { url: string }) => unknown) => void
      on: (name: string, listener: (...args: unknown[]) => void) => void
    }
    constructor(options: unknown) {
      this.options = options
      this.webContents = {
        session: {
          on: (name, listener) => {
            this.sessionListeners.set(name, [...(this.sessionListeners.get(name) ?? []), listener])
          },
          removeListener: (name, listener) => {
            this.sessionListeners.set(
              name,
              (this.sessionListeners.get(name) ?? []).filter((row) => row !== listener),
            )
          },
        },
        setWindowOpenHandler: (handler) => {
          this.openHandler = handler
        },
        on: (name, listener) => {
          this.contentListeners.set(name, [...(this.contentListeners.get(name) ?? []), listener])
        },
      }
      previewWindows.push(this)
    }
    on = (name: string, listener: (...args: unknown[]) => void): FakePreviewWindow => {
      this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener])
      return this
    }
    loadURL = async (url: string): Promise<void> => {
      this.loadedUrl = url
    }
    isDestroyed = (): boolean => this.destroyed
    isMinimized = (): boolean => false
    restore = (): void => {}
    show = (): void => {}
    focus = (): void => {}
    emitClosed = (): void => {
      if (this.closedEmitted) return
      this.closedEmitted = true
      for (const listener of this.listeners.get('closed') ?? []) listener()
    }
    destroy = (): void => {
      if (this.destroyed) return
      this.destroyed = true
      if (!this.deferClosed) this.emitClosed()
    }
  }
  interface PreviewWindowStub {
    destroyed: boolean
    deferClosed: boolean
    loadedUrl: string | undefined
    options: unknown
    openHandler: ((details: { url: string }) => unknown) | undefined
    contentListeners: Map<string, ((...args: unknown[]) => void)[]>
    sessionListeners: Map<string, ((...args: unknown[]) => void)[]>
    destroy: () => void
    emitClosed: () => void
  }

  const documentUrl = 'file:///app/index.html'
  const frame = { url: documentUrl }
  const protocolHandlers = new Map<string, (request: Request) => Promise<Response>>()
  const contentListeners = new Map<string, ((...args: unknown[]) => void)[]>()
  const contents = {
    mainFrame: frame,
    getURL: (): string => documentUrl,
    isDestroyed: (): boolean => false,
    send: (): void => {},
    session: {
      protocol: {
        handle: (scheme: string, handler: (request: Request) => Promise<Response>): void => {
          assert.equal(scheme, 'twilight-preview')
          protocolHandlers.set(scheme, handler)
        },
        unhandle: (scheme: string): void => {
          protocolHandlers.delete(scheme)
        },
      },
    },
    on: (name: string, listener: (...args: unknown[]) => void): void => {
      contentListeners.set(name, [...(contentListeners.get(name) ?? []), listener])
    },
    once: (name: string, listener: (...args: unknown[]) => void): void => {
      const wrapper = (...args: unknown[]): void => {
        contents.removeListener(name, wrapper)
        listener(...args)
      }
      contents.on(name, wrapper)
    },
    removeListener: (name: string, listener: (...args: unknown[]) => void): void => {
      contentListeners.set(
        name,
        (contentListeners.get(name) ?? []).filter((row) => row !== listener),
      )
    },
  }
  const emitContents = (name: string, ...args: unknown[]): void => {
    for (const listener of [...(contentListeners.get(name) ?? [])]) listener(...args)
  }
  const mainWindow = { isDestroyed: (): boolean => false, webContents: contents }
  const event = { sender: contents, senderFrame: frame }
  const confirmations: TrustedConfirmationRequest[] = []
  let allowOpen = false
  let onConfirm: (() => void | Promise<void>) | undefined
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      confirmations.push(request)
      const hook = onConfirm
      onConfirm = undefined
      await hook?.()
      return allowOpen
    },
  }
  const openedExternal: string[] = []
  const openedPaths: string[] = []
  let openPathResult = ''
  const shell = {
    openExternal: async (url: string): Promise<void> => {
      openedExternal.push(url)
    },
    openPath: async (path: string): Promise<string> => {
      openedPaths.push(path)
      return openPathResult
    },
  }
  const bundled = await build({
    stdin: {
      contents: ["export { registerResourceIpc } from './src/resources/resource-ipc.ts'", "export { ToolExecutionError } from './src/execution/tools/tool-registry.ts'"].join('\n'),
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'ts',
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    // Worker-only import.meta.url paths are unreachable in this CJS test bundle; avoid noisy esbuild warnings.
    logOverride: { 'empty-import-meta': 'silent' },
  })
  const module = { exports: {} }
  const require = createRequire(import.meta.url)
  runInNewContext(bundled.outputFiles[0]!.text, {
    URL,
    URLSearchParams,
    Request,
    Response,
    Headers,
    Buffer,
    process,
    TextEncoder,
    TextDecoder,
    AbortController,
    AbortSignal,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    structuredClone,
    console,
    crypto,
    module,
    exports: module.exports,
    require: (name: string): unknown =>
      name === 'electron'
        ? {
            BrowserWindow: FakePreviewWindow,
            ipcMain,
            shell,
          }
        : require(name),
  })
  const exported = module.exports as {
    registerResourceIpc: RegisterResourceIpc
    ToolExecutionError: new (code: string, message: string) => Error
  }
  const { registerResourceIpc } = exported
  bundleToolExecutionError.create = (code, message) => new exported.ToolExecutionError(code, message)
  const dispose = registerResourceIpc(
    { use: async <T>(operation: (value: ResourceResources) => T | Promise<T>): Promise<T> => operation(resources) },
    mainWindow,
    documentUrl,
    {
      resolve: async (): Promise<never> => {
        throw new Error('No Office conversion')
      },
    },
    trusted,
  )
  const invoke = async (channel: string, input: unknown): Promise<unknown> => {
    const handler = handlers.get(channel)
    assert.ok(handler, channel)
    return await handler(event, input)
  }
  try {
    const resource = presentedResource(scope.conversationId, page)
    const content = await invoke(resourceMethods.readResource.channel, { ...scope, resource, requestId: 'read' })
    assert.ok(content && typeof content === 'object' && 'version' in content)
    const version = (content as { version: string }).version
    const protocolHandler = protocolHandlers.get('twilight-preview')
    assert.ok(protocolHandler)

    const first = (await invoke(resourceMethods.prepareHtmlPreview.channel, {
      ...scope,
      resource,
      requestId: 'preview-one',
      version,
      interactive: false,
      assets: [],
    })) as { url: string }
    assert.equal((await protocolHandler(new Request(first.url))).status, 200)
    await invoke(resourceMethods.openPreviewWindow.channel, first)
    assert.equal(previewWindows.length, 1)
    const previewWindow = previewWindows[0]!
    assert.equal(previewWindow.loadedUrl, first.url)
    const previewOptions = previewWindow.options as { show?: boolean; webPreferences?: Record<string, unknown> }
    assert.equal(previewOptions.show, true)
    assert.equal(previewOptions.webPreferences?.sandbox, true)
    assert.equal(previewOptions.webPreferences?.contextIsolation, true)
    assert.equal(previewOptions.webPreferences?.nodeIntegration, false)
    assert.equal(previewOptions.webPreferences?.nodeIntegrationInSubFrames, false)
    assert.equal(previewOptions.webPreferences?.webviewTag, false)
    assert.equal(Object.hasOwn(previewOptions.webPreferences ?? {}, 'preload'), false)
    assert.equal((previewWindow.openHandler?.({ url: 'https://attacker.invalid/' }) as { action?: string } | undefined)?.action, 'deny')
    assert.ok((previewWindow.contentListeners.get('will-navigate')?.length ?? 0) > 0)
    assert.ok((previewWindow.sessionListeners.get('will-download')?.length ?? 0) > 0)
    emitContents('did-start-navigation', {}, documentUrl, false, true)
    assert.equal(previewWindow.destroyed, true)
    assert.equal(previewWindow.sessionListeners.get('will-download')?.length ?? 0, 0)
    assert.equal((await protocolHandler(new Request(first.url))).status, 404, 'reload must discard issued preview documents')

    const second = (await invoke(resourceMethods.prepareHtmlPreview.channel, {
      ...scope,
      resource,
      requestId: 'preview-two',
      version,
      interactive: false,
      assets: [],
    })) as { url: string }
    await invoke(resourceMethods.openPreviewWindow.channel, second)
    assert.equal(previewWindows.length, 2)
    const secondWindow = previewWindows[1]!
    assert.equal(secondWindow.destroyed, false)
    // A late closed event from an older window must not release or close a replacement window for the same URL.
    secondWindow.deferClosed = true
    secondWindow.destroy()
    await invoke(resourceMethods.openPreviewWindow.channel, second)
    assert.equal(previewWindows.length, 3)
    const replacementWindow = previewWindows[2]!
    secondWindow.emitClosed()
    assert.equal(replacementWindow.destroyed, false)
    assert.equal((await protocolHandler(new Request(second.url))).status, 200, 'stale close must not release the replacement preview document')
    emitContents('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
    assert.equal(replacementWindow.destroyed, true)
    assert.equal((await protocolHandler(new Request(second.url))).status, 404, 'renderer crash must discard issued preview documents')

    allowOpen = false
    await assert.rejects(invoke(resourceMethods.openWebLink.channel, { ...scope, url: 'https://example.invalid/doc?x=1' }), /操作已取消/)
    assert.equal(openedExternal.length, 0)
    assert.equal(confirmations.at(-1)?.kind, 'external-link')
    assert.match(confirmations.at(-1)?.detail ?? '', /https:\/\/example\.invalid\/doc\?x=1/)
    allowOpen = true
    assert.equal(((await invoke(resourceMethods.openWebLink.channel, { ...scope, url: 'https://example.invalid/doc?x=1' })) as { opened: boolean }).opened, true)
    assert.deepEqual(openedExternal, ['https://example.invalid/doc?x=1'])
    const openInput = { ...scope, resource: presentedResource(scope.conversationId, openTarget) }
    allowOpen = false
    await assert.rejects(invoke(resourceMethods.openSourceFile.channel, openInput), /操作已取消/)
    assert.equal(openedPaths.length, 0)
    assert.equal(confirmations.at(-1)?.kind, 'open-source-file')
    assert.match(confirmations.at(-1)?.detail ?? '', new RegExp(escapedText(openTarget).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    allowOpen = true
    assert.equal(((await invoke(resourceMethods.openSourceFile.channel, openInput)) as { opened: boolean }).opened, true)
    assert.deepEqual(openedPaths, [openTarget])
    openPathResult = 'failed to launch'
    await assert.rejects(invoke(resourceMethods.openSourceFile.channel, { ...scope, resource: presentedResource(scope.conversationId, failTarget) }), /系统应用未能打开源文件/)
    assert.deepEqual(openedPaths, [openTarget, failTarget])
    openPathResult = ''
    onConfirm = (): void => {
      rmSync(driftTarget)
    }
    await assert.rejects(invoke(resourceMethods.openSourceFile.channel, { ...scope, resource: presentedResource(scope.conversationId, driftTarget) }), /源文件已移动、删除或不存在/)
    assert.equal(confirmations.at(-1)?.kind, 'open-source-file')
    assert.equal(openedPaths.length, 2, 'deleted source file must not reach shell.openPath')

    const reusable = (await invoke(resourceMethods.prepareHtmlPreview.channel, {
      ...scope,
      resource,
      requestId: 'preview-reuse',
      version,
      interactive: false,
      assets: [],
    })) as { url: string }
    await invoke(resourceMethods.openPreviewWindow.channel, reusable)
    const reuseWindow = previewWindows.at(-1)!
    assert.equal(reuseWindow.destroyed, false)
    const previewCount = previewWindows.length
    await invoke(resourceMethods.openPreviewWindow.channel, reusable)
    assert.equal(previewWindows.length, previewCount, 'an authorized preview window is reused without creating another window')
    writeFileSync(page, '<!doctype html><h1>Changed</h1>')
    await assert.rejects(invoke(resourceMethods.openPreviewWindow.channel, reusable), /源文件已变化|重新加载/)
    assert.equal(reuseWindow.destroyed, true, 'a changed source must close the stale preview window on reuse')
    assert.equal((await protocolHandler(new Request(reusable.url))).status, 404, 'a rejected preview reuse must release its document')
  } finally {
    await dispose()
  }
  assert.equal(protocolHandlers.has('twilight-preview'), false)
})
