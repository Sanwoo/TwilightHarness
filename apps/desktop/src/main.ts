import { installOutboundProxy, outboundProxyEnvironment, resolveOutboundProxy } from './platform/network/outbound-proxy.ts'
import { nativeChannels, processMethods, runtimeResourceChannels, speechChannels } from '@workspace/shared/capabilities'
import { channels, localChannels, profileMethods, quitChannels, quitMethods, windowVisibilityChannels, type LocalNotice, type ProfileSummary, type RuntimeStatus } from '@workspace/shared/shell'

import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, powerMonitor, protocol, safeStorage, Tray, type Event } from 'electron'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { moduleResources } from './app/packaged-resources.ts'
import { createBuiltinPlugins, type PluginRuntime } from './app/plugin-runtime.ts'
import { installWindowPolicy, parseDevUrl, shouldHideOnClose } from './app/policy.ts'
import { registerBrowserIpc } from './capabilities/browser/browser-ipc.ts'
import { startRuntime, type RuntimeHost } from './execution/runtime/runtime-process-host.ts'
import { createQuitPreparation } from './app/quit-preparation.ts'
import { createIpcRegistration } from './app/ipc/ipc-registration.ts'
import { registerMcpIpc } from './capabilities/mcp/mcp-ipc.ts'
import { registerNativeIpc } from './capabilities/native/native-ipc.ts'
import { openNativeService, type NativeService } from './capabilities/native/native-service.ts'
import { openPluginManager, type PluginManager } from './extensions/plugins/plugin-manager.ts'
import { registerPluginManagerTool } from './extensions/plugins/plugin-tools.ts'
import { registerResourceIpc } from './resources/resource-ipc.ts'
import type { RuntimeProbeStorage } from './storage/runtime-probe-checkpoints.ts'
import { openRuntimeProbeStorage } from './storage/runtime-probe-store.ts'

import { maintenanceMenu } from './app/maintenance-menu.ts'
import { createProfileController, type ProfileController } from './app/profile-controller.ts'
import { hostProfile, initializeProfile } from './app/profile.ts'
import { configureBrowserBinary } from './capabilities/browser/browser-binary.ts'
import { closeDesktopBrowser, closeDesktopBrowserSession, createDesktopBrowser, desktopBrowserMenu, onBrowserMenuChange, restoreDesktopBrowser } from './capabilities/browser/browser-desktop.ts'
import { registerTaskIpc } from './execution/control/task-ipc.ts'
import { registerLocalIpc } from './app/ipc/local-ipc.ts'
import { runtimeTarget } from './platform/primary-runtime/runtime-definition.ts'
import { createRuntimeResolver, type RuntimeResolver } from './platform/primary-runtime/runtime-resolver.ts'
import { createProcessHost, type ProcessHost } from './platform/process/process-host.ts'

import { verifyPiInputs } from './execution/agent/pi-verifier.ts'
import { registerSpeechIpc } from './capabilities/speech/speech-ipc.ts'
import { openSpeechService, type SpeechService } from './capabilities/speech/speech-service.ts'

const here = fileURLToPath(new URL('.', import.meta.url))
const iconPlatform = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux'
const appIcon = join(here, 'public', `icon-${iconPlatform}.png`)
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
let profileDirectory: string | undefined
let profileInitializationError: unknown
if (locked) {
  try {
    profileDirectory = initializeProfile(app.getPath('userData'), profile)
  } catch (error: unknown) {
    profileInitializationError = error
  }
}
if (profileDirectory) app.setPath('sessionData', join(profileDirectory, 'chromium'))
let window: BrowserWindow | undefined
const publishWindow = (channel: string, ...values: unknown[]): void => {
  if (window && !window.isDestroyed()) window.webContents.send(channel, ...values)
}
let createWindow: (() => Promise<void>) | undefined
let creatingWindow: Promise<void> | undefined
let tray: Tray | undefined
let closeOutboundProxy: (() => Promise<void>) | undefined
let runtime: RuntimeHost | undefined
let storage: RuntimeProbeStorage | undefined
let quitting = false
let quitStage: number | undefined
let finished = false
let exitCode = 0
let quitPreparation: ReturnType<typeof createQuitPreparation> | undefined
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
  publishWindow(channels.changed, status)
}

/** Install a platform tray and keep the Dock available as the macOS fallback. */
const installRecovery = (): void => {
  const menu = Menu.buildFromTemplate([{ label: '打开 Twilight Harness', click: restore }, { type: 'separator' }, { label: '退出', click: quit }])
  try {
    const trayName = process.platform === 'darwin' ? 'tray-macosTemplate' : `tray-${iconPlatform}`
    const icon = nativeImage.createFromPath(join(here, 'public', `${trayName}.png`))
    icon.addRepresentation({ scaleFactor: 2, buffer: readFileSync(join(here, 'public', `${trayName}@2x.png`)) })
    if (process.platform === 'darwin') icon.setTemplateImage(true)
    tray = new Tray(icon)
    tray.setToolTip('Twilight Harness')
    tray.setContextMenu(menu)
    tray.on('click', restore)
  } catch (error: unknown) {
    console.error('Tray unavailable:', error)
  }
  if (process.platform === 'darwin') {
    app.dock?.setIcon(appIcon)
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

/**
 * 应用的组装入口：先准备执行宿主和 Profile 服务，再创建窗口及其 IPC。
 * Profile 和 Pi Runtime 由 main 持有，窗口关闭或重建不会结束它们；显式退出才排空写入并释放资源。
 * 新增服务需同时考虑这里的创建顺序、createWindow 的窗口绑定和 before-quit 的释放顺序。
 */
const start = async (): Promise<void> => {
  if (profileInitializationError) throw profileInitializationError
  closeOutboundProxy = await installOutboundProxy(resolveOutboundProxy(outboundProxyEnvironment()))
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
      publishWindow(runtimeResourceChannels.changed, status)
    },
  })
  processes = createProcessHost(primaryRuntime)
  native = await openNativeService({
    directory: profileDirectory!,
    processes,
    changed: (): void => {
      publishWindow(nativeChannels.changed)
    },
  })
  speech = await openSpeechService({
    directory: profileDirectory!,
    processes,
    publish: (status): void => {
      publishWindow(speechChannels.changed, status)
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
  const runtimePath = join(here, moduleResources.runtime.file)
  for (const entry of [preloadPath, runtimePath, ...(devUrl ? [] : [rendererPath])]) if (!existsSync(entry)) throw new Error(`Missing application entry: ${entry}`)
  installRecovery()
  storage = await openRuntimeProbeStorage(profileDirectory!)
  const haltRuntime = async (): Promise<void> => {
    try {
      await runtime?.stop()
    } catch {
      await runtime?.forceStop()
    }
  }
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
    browser: async (resources, task, childId, verify, signal): Promise<import('./capabilities/browser/browser-session.ts').BrowserSession> => {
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
    haltRuntime,
    /** Start a fresh private Runtime generation after a successful profile boundary. */
    startRuntime: (): void => {
      runtime = startRuntime(runtimePath, storage!, publish)
    },
    /** Publish only safe invalidation metadata; replay comes from persisted snapshots and events. */
    publish: (notice: LocalNotice): void => {
      publishWindow(localChannels.changed, notice)
    },
  })
  powerMonitor.on('suspend', (): void => {
    void local?.disconnect().catch((): void => {})
  })
  powerMonitor.on('resume', (): void => {
    void local?.resume().catch((): void => {})
  })
  await local.use((): void => {})
  /** Replace only the sandboxed window and its sender bindings; main stores and Runtime outlive it. */
  createWindow = async (): Promise<void> => {
    await disposeWindowIpc()
    const theme = await local!.use((resources) => resources.loadPreferences(resources.scope).preferences.theme ?? 'system')
    const dark = theme === 'dark' || (theme === 'system' && nativeTheme.shouldUseDarkColors)
    window = new BrowserWindow({
      title: 'Twilight Harness',
      icon: appIcon,
      width: 1440,
      height: 900,
      minWidth: 640,
      minHeight: 480,
      show: true,
      backgroundColor: dark ? '#1c1c1e' : '#fdfdfd',
      webPreferences: { preload: preloadPath, contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, plugins: true, additionalArguments: [`--twilight-theme=${theme}`] },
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
    const exitWindow = window
    const preparation = createQuitPreparation((request): void => exitWindow.webContents.send(quitChannels.changed, request))
    quitPreparation = preparation
    registration.method(quitMethods.completeQuitPreparation, preparation.complete)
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
      preparation.dispose()
      if (quitPreparation === preparation) quitPreparation = undefined
      registration.dispose()
      await Promise.all(disposeDomains.map((dispose) => dispose()))
    }
    /** Read the current status through an exact, authorized channel. */
    registration.noInput(channels.status, (): RuntimeStatus => {
      return runtime!.status()
    })
    registration.noInput(runtimeResourceChannels.status, () => primaryRuntime!.status())
    registration.method(processMethods.getSandboxSupport, () => processes!.support())
    registration.method(processMethods.getProcessOutput, (input) =>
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
    registration.method(profileMethods.getProfile, (): Promise<ProfileSummary> =>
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
        if (quitStage === undefined && !desktopSmoke && local) {
          const active = local.activeScheduleCount()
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
        if ((quitStage ?? 0) === 0 && window && !window.isDestroyed() && quitPreparation) {
          const result = await quitPreparation.prepare()
          if (result.status === 'blocked') {
            quitPreparation.cancel()
            quitting = false
            restore()
            await dialog.showMessageBox(window, { type: 'info', title: '当前输入尚未处理完成', message: result.message, detail: '请完成或取消当前处理后再退出。', buttons: ['返回应用'] })
            return
          }
          if (result.status === 'failed') throw new Error(result.message || '退出前草稿保存未确认。')
        }
        quitStage ??= 0
        // Retain successful releases across cancel/retry; several store owners cannot be closed twice.
        const releases: (() => unknown)[] = [
          () => local?.shutdown(),
          () => speech?.close(),
          () => primaryRuntime?.cancel(),
          () => plugins?.close(),
          () => releasePluginTool?.(),
          () => native?.close(),
          () => processes?.close(),
          disposeWindowIpc,
          () => storage?.drain(),
          () => pluginRuntime?.pluginHost.dispose(),
          () => primaryRuntime?.close(),
        ]
        while (quitStage < releases.length) {
          await releases[quitStage]!()
          quitStage++
        }
      } catch (error: unknown) {
        console.error('Graceful exit failed:', error)
        if (!desktopSmoke) {
          restore()
          const { response } = await dialog.showMessageBox({
            type: 'error',
            title: '尚未安全保存',
            message: '退出前的草稿或检查点保存失败或超时。',
            detail: '重试将再次等待保存。取消退出后不会继续新步骤。强制退出将丢弃未确认步骤，下次启动仅恢复最近确认快照。',
            buttons: ['取消退出', '重试保存并退出', '强制退出'],
            defaultId: 0,
            cancelId: 0,
          })
          if (response !== 2) {
            quitPreparation?.cancel()
            quitting = false
            if (response === 1) quit()
            return
          }
        } else if (exitCode === 0) exitCode = 1
        await runtime?.forceStop()
        await native?.suspend()
        await processes?.close()
      }
      await closeOutboundProxy?.()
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
