import { openNativeService, type NativeService } from './native/native-service.ts'
import { registerNativeIpc } from './native/native-ipc.ts'
import {
  nativeChannels,
  localChannels,
  windowVisibilityChannels,
  profileChannel,
  runtimeResourceChannels,
  type LocalNotice,
  type ProfileSummary,
  processChannels,
  ProcessReadInput,
  speechChannels,
} from '@workspace/shared'
import { registerBrowserIpc } from './browser/browser-ipc.ts'
import { registerMcpIpc } from './mcp/mcp-ipc.ts'
import { createIpcRegistration } from './ipc/ipc-registration.ts'
import { createBuiltinPlugins, type PluginRuntime } from './app/plugin-runtime.ts'
import { openPluginManager, type PluginManager } from './plugins/plugin-manager.ts'
import { registerPluginManagerTool } from './plugins/plugin-tools.ts'
import { app, protocol, powerMonitor, BrowserWindow, ipcMain, dialog, Menu, nativeImage, Tray, safeStorage, type Event } from 'electron'
import { registerResourceIpc } from './resources/resource-ipc.ts'
import { existsSync, mkdirSync, realpathSync, readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { channels, type RuntimeStatus } from '@workspace/contracts'
import { installWindowPolicy, parseDevUrl, shouldHideOnClose } from './app/policy.ts'
import { startRuntime, type RuntimeHost } from './execution/runtime/runtime-process-host.ts'
import { openShellStorage } from './storage/electron-shell-store.ts'
import type { ShellStorage } from './storage/shell-checkpoints.ts'

import { createProfileController, type ProfileController } from './app/profile-controller.ts'
import { registerTaskIpc } from './execution/control/task-ipc.ts'
import { registerLocalIpc } from './ipc/local-ipc.ts'
import { createDesktopBrowser, closeDesktopBrowser, closeDesktopBrowserSession, restoreDesktopBrowser, desktopBrowserMenu, onBrowserMenuChange } from './browser/browser-desktop.ts'
import { configureBrowserBinary } from './browser/browser-binary.ts'
import { hostProfile, initializeProfile } from './app/profile.ts'
import { maintenanceMenu } from './app/maintenance-menu.ts'
import { createRuntimeResolver, type RuntimeResolver } from './primary-runtime/runtime-resolver.ts'
import { runtimeTarget } from './primary-runtime/pins.ts'
import { createProcessHost, type ProcessHost } from './process/process-host.ts'

import { verifyPiInputs } from './execution/agent/pi-verifier.ts'
import { openSpeechService, type SpeechService } from './speech/speech-service.ts'
import { registerSpeechIpc } from './speech/speech-ipc.ts'

const here = fileURLToPath(new URL('.', import.meta.url))
protocol.registerSchemesAsPrivileged([
  { scheme: 'twilight-preview', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: 'twilight-plugin', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
])
const testPath = process.argv.find((argument: string): boolean => argument.startsWith('--test-user-data='))?.slice('--test-user-data='.length)
const desktopSmoke = process.argv.includes('--desktop-smoke')
const profile = hostProfile(process.argv)

// Apply test isolation before ready and before acquiring the single-instance lock.
if (testPath) {
  const candidate = resolve(testPath)
  mkdirSync(candidate, { recursive: true })
  const canonical = realpathSync(candidate)
  if (!canonical.startsWith(realpathSync(tmpdir()) + sep) || !canonical.split(sep).at(-1)?.startsWith('TwilightHarness-'))
    throw new Error('Test userData must be a TwilightHarness-* temporary directory')
  app.setPath('userData', canonical)
  app.setPath('sessionData', join(canonical, 'session'))
  app.setPath('crashDumps', join(canonical, 'crashes'))
} else if (desktopSmoke) throw new Error('Smoke tests require isolated userData')

const locked = app.requestSingleInstanceLock()
const profileDirectory = locked ? initializeProfile(app.getPath('userData'), profile) : undefined
if (profileDirectory) app.setPath('sessionData', join(profileDirectory, 'chromium'))
let window: BrowserWindow | undefined
let createWindow: (() => Promise<void>) | undefined
let creatingWindow: Promise<void> | undefined
let tray: Tray | undefined
let runtime: RuntimeHost | undefined
let storage: ShellStorage | undefined
let quitting = false
let finished = false
let exitCode = 0
let disposeWindowIpc = (): Promise<void> => Promise.resolve()
let local: ProfileController | undefined
let primaryRuntime: RuntimeResolver | undefined
let processes: ProcessHost | undefined
let native: NativeService | undefined
let speech: SpeechService | undefined
let pluginRuntime: PluginRuntime | undefined
let plugins: PluginManager | undefined
let releasePluginTool: (() => void) | undefined
/** Restore the existing window without replacing its Runtime. */
const restore = (): void => {
  if (!window || window.isDestroyed()) {
    if (!quitting && createWindow && !creatingWindow)
      creatingWindow = createWindow().finally((): void => {
        creatingWindow = undefined
      })
    return
  }
  if (window.isMinimized()) window.restore()
  window.show()
  window.webContents.send(windowVisibilityChannels.changed, true)
  window.focus()
}

/** Begin an explicit exit; before-quit performs Runtime cleanup. */
const quit = (): void => {
  app.quit()
}

/** Forward sanitized status only to our own live document. */
let lastRuntimePhase: RuntimeStatus['phase'] | undefined
const publish = (status: RuntimeStatus): void => {
  if (status.phase === 'ready' && lastRuntimePhase !== 'ready' && !quitting) void local?.use((resources): void => resources.schedules?.requestDrive()).catch((): void => {})
  lastRuntimePhase = status.phase
  if (status.phase === 'failed') void local?.disconnect(true).catch((error: unknown): void => console.error('Runtime disconnect failed:', error))
  if (window && !window.isDestroyed()) window.webContents.send(channels.changed, status)
}

/** Install a platform tray and keep the Dock available as the macOS fallback. */
const installRecovery = (): void => {
  const menu = Menu.buildFromTemplate([{ label: '打开 Twilight Harness', click: restore }, { type: 'separator' }, { label: '退出', click: quit }])
  try {
    const pixels = Buffer.alloc(16 * 16 * 4)
    for (let y = 2; y < 14; y++)
      for (let x = 2; x < 14; x++) {
        if (x < 5 || (y > 5 && y < 9)) pixels.fill(255, (y * 16 + x) * 4, (y * 16 + x) * 4 + 4)
      }
    const icon = nativeImage.createFromBitmap(pixels, { width: 16, height: 16 })
    icon.setTemplateImage(true)
    tray = new Tray(icon)
    tray.setToolTip('Twilight Harness')
    tray.setContextMenu(menu)
    tray.on('click', restore)
  } catch (error: unknown) {
    console.error('Tray unavailable:', error)
  }
  if (process.platform === 'darwin') {
    void app.dock?.show()
    app.dock?.setMenu(menu)
  }
  const updateBrowserMenu = (): void => {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: 'Twilight Harness',
          submenu: [
            { label: '显示窗口', click: restore },
            ...maintenanceMenu((): ProfileController | undefined => local),
            { label: '浏览器', submenu: desktopBrowserMenu(), enabled: desktopBrowserMenu().length > 0 },
            { label: '退出', accelerator: 'CommandOrControl+Q', click: quit },
          ],
        },
        { role: 'editMenu' },
      ]),
    )
  }
  onBrowserMenuChange(updateBrowserMenu)
  updateBrowserMenu()
}

/** Start the isolated Runtime and the sandboxed local renderer. */
const start = async (): Promise<void> => {
  pluginRuntime = createBuiltinPlugins()
  const { registry: toolRegistry, pluginHost } = pluginRuntime
  if (app.isPackaged) configureBrowserBinary(process.resourcesPath)
  const runtimeSource = app.isPackaged
    ? join(process.resourcesPath, 'primary-runtime')
    : resolve(process.env.TWILIGHT_PRIMARY_RUNTIME ?? join(here, '../../../.runtime', runtimeTarget(process.platform, process.arch) ?? 'unsupported', 'primary-runtime'))
  primaryRuntime = createRuntimeResolver({
    source: runtimeSource,
    manifestPin: app.isPackaged ? join(here, 'primary-runtime.sha256') : `${runtimeSource}.sha256`,
    directory: join(profileDirectory!, 'runtime'),
    publish: (status): void => {
      if (window && !window.isDestroyed()) window.webContents.send(runtimeResourceChannels.changed, status)
    },
  })
  processes = createProcessHost(primaryRuntime)
  native = await openNativeService({
    directory: profileDirectory!,
    processes,
    changed: (): void => {
      if (window && !window.isDestroyed()) window.webContents.send(nativeChannels.changed)
    },
  })
  speech = await openSpeechService({
    directory: profileDirectory!,
    processes,
    publish: (status): void => {
      if (window && !window.isDestroyed()) window.webContents.send(speechChannels.changed, status)
    },
  })
  plugins = await openPluginManager({ directory: profileDirectory!, host: pluginHost, processes, runtime: primaryRuntime })
  releasePluginTool = registerPluginManagerTool(toolRegistry)
  protocol.handle('twilight-plugin', (request) => {
    try {
      const path = pluginHost.clientFile(request.url)
      const type = path.endsWith('.js') || path.endsWith('.mjs') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'application/octet-stream'
      return new Response(readFileSync(path), { headers: { 'Content-Type': type, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })
    } catch {
      return new Response('Plugin resource unavailable', { status: 403 })
    }
  })
  const devUrl = parseDevUrl(process.env.TWILIGHT_RENDERER_URL, app.isPackaged)
  const rendererPath = app.isPackaged ? join(app.getAppPath(), 'renderer/index.html') : resolve(here, '../../renderer/dist/index.html')
  const documentUrl = devUrl ?? pathToFileURL(rendererPath).href
  const preloadPath = join(here, 'preload.cjs')
  const runtimePath = join(here, 'runtime.js')
  for (const entry of [preloadPath, runtimePath, ...(devUrl ? [] : [rendererPath])]) if (!existsSync(entry)) throw new Error(`Missing application entry: ${entry}`)
  installRecovery()
  storage = await openShellStorage(profileDirectory!)
  local = createProfileController({
    ...pluginRuntime,
    native,
    plugins,
    processHost: processes,
    closeBrowser: closeDesktopBrowser,
    closeSessionBrowser: async (resources, task, childId): Promise<void> => {
      const id = childId ? task.children.find((child) => child.id === childId)?.work?.agent.sessionId : resources.conversations.find(task.taskId)?.id
      if (id) await native?.cancel(id)
      await closeDesktopBrowserSession(resources, task, childId)
    },
    restoreBrowser: async (resources): Promise<void> => {
      await restoreDesktopBrowser(resources)
    },
    browser: async (resources, task, childId, verify, signal): Promise<import('./browser/browser-session.ts').BrowserSession> => {
      if (!resources.executionSettings().settings.browserEnabled) throw new Error('Browser disabled; enable it in settings first')
      return createDesktopBrowser(resources, task, childId, verify, signal)
    },
    /** Dispatch to this profile's private Runtime. */
    runPi: (run, handle, signal): Promise<void> => {
      if (!runtime) return Promise.reject(new Error('Runtime unavailable'))
      return runtime.runPi(run, handle, signal)
    },
    releasePiAgent: (sessionId): void => runtime?.releasePiAgent(sessionId),
    userData: app.getPath('userData'),
    crypto: safeStorage,
    platform: process.platform,
    identity: profile,
    /** Finish the old Runtime before another profile can admit work. */
    stopRuntime: async (): Promise<void> => {
      await runtime?.stop()
    },
    /** Explicit recovery retires the old utility and drains accepted writes before reading replacement state. */
    haltRuntime: async (): Promise<void> => {
      try {
        await runtime?.stop()
      } catch {
        await runtime?.forceStop()
      }
    },
    /** Start a fresh private Runtime generation after a successful profile boundary. */
    startRuntime: (): void => {
      runtime = startRuntime(runtimePath, storage!, publish)
    },
    /** After explicit disk reconciliation, replace the stopped/failed Runtime with a fresh generation. */
    resetRuntime: async (): Promise<void> => {
      try {
        await runtime?.stop()
      } catch {
        await runtime?.forceStop()
      }
      runtime = startRuntime(runtimePath, storage!, publish)
    },
    /** Publish only safe invalidation metadata; replay comes from persisted snapshots and events. */
    publish: (notice: LocalNotice): void => {
      if (window && !window.isDestroyed()) window.webContents.send(localChannels.changed, notice)
    },
  })
  powerMonitor.on('suspend', (): void => {
    void local?.disconnect().catch((): void => {})
  })
  powerMonitor.on('resume', (): void => {
    void local
      ?.use(async (resources): Promise<void> => {
        await resources.taskControl?.reconnect()
        resources.schedules?.requestDrive()
      })
      .catch((): void => {})
  })
  await local.use((): void => {})
  /** Replace only the sandboxed window and its sender bindings; main stores and Runtime outlive it. */
  createWindow = async (): Promise<void> => {
    await disposeWindowIpc()
    window = new BrowserWindow({
      title: 'Twilight Harness',
      width: 1440,
      height: 900,
      minWidth: 640,
      minHeight: 480,
      show: true,
      webPreferences: { preload: preloadPath, contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, plugins: true },
    })
    installWindowPolicy(window, { documentUrl, rendererPath, devUrl })
    /** Hide only if the user retains a working recovery entry. */
    window.on('close', (event: Event): void => {
      // Keep the recovery window alive while an exit checkpoint or failure dialog is pending.
      if (quitting && !finished) {
        event.preventDefault()
        return
      }
      if (shouldHideOnClose(quitting, !!tray && !tray.isDestroyed(), process.platform === 'darwin' && !!app.dock?.isVisible())) {
        event.preventDefault()
        window?.hide()
        window?.webContents.send(windowVisibilityChannels.changed, false)
      } else if (!quitting) {
        event.preventDefault()
        quit()
      }
    })
    const registration = createIpcRegistration(ipcMain, window, documentUrl)
    const disposeDomains = [
      registerNativeIpc(native!, local!, window, documentUrl),
      registerSpeechIpc(speech!, local!, window, documentUrl),
      registerMcpIpc(local!, window, documentUrl),
      registerResourceIpc(local!, window, documentUrl, primaryRuntime!),
      registerBrowserIpc(local!, window, documentUrl),
      registerLocalIpc(
        local!,
        window,
        documentUrl,
        (taskId, version, attempt) => runtime?.taskStream(taskId, version, attempt) ?? null,
        (listener): (() => void) => runtime?.onTaskStream(listener) ?? ((): void => {}),
      ),
      registerTaskIpc(local!, window, documentUrl),
    ]
    disposeWindowIpc = async (): Promise<void> => {
      registration.dispose()
      await Promise.all(disposeDomains.map((dispose) => dispose()))
    }
    /** Read the current status through an exact, authorized channel. */
    registration.noInput(channels.status, (): RuntimeStatus => {
      return runtime!.status()
    })
    registration.noInput(runtimeResourceChannels.status, () => primaryRuntime!.status())
    registration.noInput(processChannels.support, () => processes!.support())
    registration.input(processChannels.read, ProcessReadInput, (input) =>
      local!.use((resources) => {
        if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new Error('Stale process selection')
        const project = resources.projectSnapshot(input.projectId)
        const task = resources.readTask(input.taskId)
        if (!project?.permissions.fileAccess || task.projectId !== input.projectId || task.authorization?.fileAccess === false) throw new Error('Process output authority revoked')
        if (task.version !== input.taskVersion || !task.agent) return null
        verifyPiInputs(resources.registry, task, task.agent, project)
        const tool = task.tools.find((tool) => tool.id === input.toolId && tool.attempt === task.attempt && (!tool.actorId || tool.actorId === task.taskId))
        if (!tool?.executionStartedAt || tool.result) return null
        return resources.processes?.read(tool.id, input.cursor) ?? null
      }),
    )
    registration.noInput(runtimeResourceChannels.prepare, () => {
      if (quitting) throw new Error('Application is quitting')
      return primaryRuntime!.prepare()
    })
    registration.noInput(runtimeResourceChannels.cancel, () => primaryRuntime!.cancel())
    /** Start only the fixed offline probe through an exact, authorized channel. */
    registration.noInput(channels.probe, (): void => {
      if (quitting) throw new Error('Application is quitting')
      runtime!.probe()
    })
    registration.noInput(profileChannel, (): Promise<ProfileSummary> =>
      local!.use((resources): ProfileSummary => ({
        id: profile.profileId,
        hasApiKey: resources.models.view().providers.some((provider) => provider.hasKey),
      })),
    )
    await window.loadURL(documentUrl)
  }
  await createWindow()
}

if (!locked) {
  app.exit(0)
} else {
  process.on('SIGTERM', quit)
  process.on('SIGINT', quit)
  app.on('second-instance', (_event: Event, argv: string[]): void => {
    restore()
    if (hostProfile(argv).profileId !== profile.profileId) dialog.showErrorBox('请先退出当前 Profile', '退出 Twilight Harness 后，使用 --profile=<名称> 启动另一个本机 Profile。')
  })
  app.on('activate', restore)
  /** A destroyed renderer does not own application lifetime; tray/Dock can reconstruct it. */
  app.on('window-all-closed', (): void => {})
  /** Keep Runtime alive until an explicit application quit. */
  app.on('before-quit', (event: Event): void => {
    if (finished) return
    event.preventDefault()
    if (quitting) return
    quitting = true
    /** Release Runtime and tray before ending the main process. */
    void (async (): Promise<void> => {
      try {
        if (!desktopSmoke && local) {
          const active = await local.use((resources) => resources.schedules?.list().tasks.filter((task) => task.status === 'active').length ?? 0)
          if (active) {
            if (!window || window.isDestroyed()) await createWindow?.()
            restore()
            if (!window || window.isDestroyed()) throw new Error('请打开应用窗口后重试日程退出检查。')
            // Parentless macOS message boxes block main's control heartbeat. Use a window sheet.
            const { response } = await dialog.showMessageBox(window, {
              type: 'question',
              title: '退出 Twilight Harness',
              message: `仍有 ${active} 个启用的日程。`,
              detail: '退出后不会定时投递，也不会唤醒电脑。下次启动后重新扫描，周期日程只补最新一次。',
              buttons: ['取消退出', '退出应用'],
              defaultId: 0,
              cancelId: 0,
            })
            if (response === 0) {
              quitting = false
              return
            }
          }
        }
        await speech?.close()
        await primaryRuntime?.cancel()
        await plugins?.close()
        releasePluginTool?.()
        await local?.shutdown()
        await native?.close()
        await processes?.close()
        await disposeWindowIpc()
        await runtime?.stop()
        await storage?.drain()
        await pluginRuntime?.pluginHost.dispose()
        await primaryRuntime?.close()
      } catch (error: unknown) {
        console.error('Graceful exit failed:', error)
        if (!desktopSmoke) {
          restore()
          const { response } = await dialog.showMessageBox({
            type: 'error',
            title: '尚未安全保存',
            message: '退出前的检查点保存失败或超时。',
            detail: '重试将再次等待保存。取消退出后不会继续新步骤。强制退出将丢弃未确认步骤，下次启动仅恢复最近确认快照。',
            buttons: ['取消退出', '重试保存并退出', '强制退出'],
            defaultId: 0,
            cancelId: 0,
          })
          if (response !== 2) {
            quitting = false
            if (response === 1) quit()
            return
          }
        } else if (exitCode === 0) exitCode = 1
        await runtime?.forceStop()
        await native?.suspend()
        await processes?.close()
      }
      tray?.destroy()
      finished = true
      app.exit(exitCode)
    })()
  })
  /** Fail visibly and clean up if startup rejects. */
  void app
    .whenReady()
    .then(start)
    .catch((error: unknown): void => {
      console.error(error)
      if (!desktopSmoke) dialog.showErrorBox('Twilight Harness 启动失败', error instanceof Error ? error.message : '无法初始化桌面存储或 Runtime。')
      exitCode = 1
      quit()
    })
}
