import { localChannels, type LocalNotice } from '@workspace/shared/shell'

import { app, dialog, powerMonitor, protocol, safeStorage, type Event } from 'electron'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createDesktopRuntimeState, type DesktopRuntimeState } from './app/lifecycle/desktop-state.ts'
import { createDiagnostics } from './app/diagnostics.ts'
import { piExporterStatistics } from './execution/runtime/otlp-exporter.ts'
import { setIpcFailureObserver } from './platform/ipc/ipc-observer.ts'
import { configureTestUserData } from './app/test-user-data.ts'
import { createMainWindow, publishRuntimeStatus, publishWindow, restoreWindow, type MainWindowHarnessIpc } from './app/main-window.ts'
import { moduleResources } from './platform/resources/packaged-resources.ts'
import { parseDevUrl } from './platform/electron/window-policy.ts'
import { hostProfile, type LocalIdentity } from './profile/directory.ts'
import { createProfileController } from './app/profile-controller.ts'
import { installQuitFlow } from './app/quit-flow.ts'
import { initializeLaunchProfile, launchInBackground, type LaunchProfile } from './app/startup-profile.ts'
import { startMainServices, type MainServices } from './app/main-services.ts'
import { installRecovery } from './app/recovery.ts'
import { createTrustedConfirmation } from './app/trusted-confirmation.ts'
import { closeDesktopBrowser, closeDesktopBrowserSession, createDesktopBrowser, restoreDesktopBrowser } from './capabilities/browser/browser-desktop.ts'
import { startRuntime } from './execution/runtime/runtime-process-host.ts'
import { runtimeTarget } from './platform/primary-runtime/runtime-definition.ts'

export interface DesktopBootstrapOptions {
  /** Enabled only by the test harness composition, never by packaged product launch settings. */
  allowFakeModel?: boolean
  /** Test harness preload path; product entries always load the sibling preload.cjs. */
  preloadPath?: string
  /** Test harness window IPC seam; handler lifetime is owned by the normal window IPC disposal. */
  registerHarnessIpc?: MainWindowHarnessIpc
  /** Test harness seam for defining fixtures without exposing a renderer execution mode. */
  onProfileReady?: (controller: ReturnType<typeof createProfileController>) => void
}

interface StartupPaths {
  devUrl: string | undefined
  rendererPath: string
  documentUrl: string
  preloadPath: string
  runtimePath: string
  runtimeSource: string
}

/** Resolve packaged or development entry paths and validate that every required file exists. */
const resolveStartupPaths = (options: DesktopBootstrapOptions, here: string): StartupPaths => {
  const devUrl = parseDevUrl(process.env.TWILIGHT_RENDERER_URL, app.isPackaged)
  const rendererPath = app.isPackaged ? join(app.getAppPath(), 'renderer/index.html') : resolve(here, '../../renderer/dist/index.html')
  const documentUrl = devUrl ?? pathToFileURL(rendererPath).href
  const preloadPath = options.preloadPath ? resolve(options.preloadPath) : join(here, 'preload.cjs')
  const runtimePath = join(here, moduleResources.runtime.file)
  for (const entry of [preloadPath, runtimePath, ...(devUrl ? [] : [rendererPath])]) if (!existsSync(entry)) throw new Error(`Missing application entry: ${entry}`)
  const runtimeSource = app.isPackaged
    ? join(process.resourcesPath, 'primary-runtime')
    : resolve(process.env.TWILIGHT_PRIMARY_RUNTIME ?? join(here, '../../../.runtime', runtimeTarget(process.platform, process.arch) ?? 'unsupported', 'primary-runtime'))
  return { devUrl, rendererPath, documentUrl, preloadPath, runtimePath, runtimeSource }
}

/** Stop the current Runtime gracefully, falling back to a forced stop when draining fails. */
const haltAppRuntime = async (state: DesktopRuntimeState): Promise<void> => {
  try {
    await state.runtime?.stop()
  } catch {
    await state.runtime?.forceStop()
  }
}

/** Compose the profile controller with main-owned services and Runtime lifecycle hooks. */
const createMainProfileController = (input: {
  state: DesktopRuntimeState
  services: MainServices
  runtimePath: string
  profile: LocalIdentity
  allowFakeModel: boolean
}): ReturnType<typeof createProfileController> => {
  const { state, services, runtimePath, profile, allowFakeModel } = input
  return createProfileController({
    ...services.pluginRuntime,
    native: services.native,
    plugins: services.plugins,
    processHost: services.processes,
    lifecycle: state.lifecycle,
    closeBrowser: closeDesktopBrowser,
    closeSessionBrowser: async (resources, task, childId): Promise<void> => {
      const id = childId ? task.children.find((child) => child.id === childId)?.work?.agent.sessionId : resources.conversations.find(task.taskId)?.id
      if (id) await services.native.cancel(id)
      await closeDesktopBrowserSession(resources, task, childId)
    },
    restoreBrowser: async (resources): Promise<void> => {
      await restoreDesktopBrowser(resources)
    },
    browser: async (resources, task, childId, verify, signal): Promise<import('./capabilities/browser/browser-session.ts').BrowserSession> => {
      if (!resources.executionSettings().settings.browserEnabled) throw new Error('Browser disabled; enable it in settings first')
      return createDesktopBrowser(resources, task, childId, verify, signal)
    },
    /** Dispatch to this profile's private Runtime after rejecting test-only execution in product composition. */
    runPi: (run, handle, signal): Promise<void> => {
      if (!state.runtime) return Promise.reject(new Error('Runtime unavailable'))
      if (!allowFakeModel && run.mode === 'fake') return Promise.reject(new Error('演示会话仅用于开发与测试，不能继续执行。'))
      return state.runtime.runPi(run, handle, signal)
    },
    releasePiAgent: (sessionId): void => state.runtime?.releasePiAgent(sessionId),
    userData: app.getPath('userData'),
    crypto: safeStorage,
    platform: process.platform,
    identity: profile,
    allowFakeModel,
    /** Finish the old Runtime before another profile can admit work. */
    stopRuntime: async (): Promise<void> => {
      await state.runtime?.stop()
    },
    /** Explicit recovery retires the old utility and drains accepted writes before reading replacement state. */
    haltRuntime: () => haltAppRuntime(state),
    /** Start a fresh private Runtime generation after a successful profile boundary. */
    startRuntime: (): void => {
      state.runtime = startRuntime(runtimePath, services.storage, (status): void => publishRuntimeStatus(state, status))
    },
    /** Publish only safe invalidation metadata; replay comes from persisted snapshots and events. */
    publish: (notice: LocalNotice): void => {
      publishWindow(state, localChannels.changed, notice)
    },
  })
}

/** Prepare main-owned services and the profile controller, then create the first window. */
const startDesktop = async (input: {
  state: DesktopRuntimeState
  diagnostics: ReturnType<typeof createDiagnostics>
  launch: LaunchProfile
  options: DesktopBootstrapOptions
  profile: LocalIdentity
  here: string
  iconPlatform: string
  appIcon: string
  allowFakeModel: boolean
  background: boolean
}): Promise<void> => {
  const { state, diagnostics, launch, options, profile, here, iconPlatform, appIcon, allowFakeModel, background } = input
  if (launch.error) throw launch.error
  diagnostics.mark('app-ready')
  const { devUrl, rendererPath, documentUrl, preloadPath, runtimePath, runtimeSource } = resolveStartupPaths(options, here)
  const services = await startMainServices({
    profileDirectory: launch.directory!,
    userData: app.getPath('userData'),
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    primaryRuntimeSource: runtimeSource,
    manifestPin: app.isPackaged ? join(here, 'primary-runtime.sha256') : `${runtimeSource}.sha256`,
    publish: (channel, ...values): void => publishWindow(state, channel, ...values),
    lifecycle: state.lifecycle,
    diagnostics,
    beforeStorage: (): void => installRecovery(state, { here, iconPlatform, appIcon }),
  })
  state.services = services
  state.local = createMainProfileController({ state, services, runtimePath, profile, allowFakeModel })
  options.onProfileReady?.(state.local)
  powerMonitor.on('suspend', (): void => {
    void state.local?.disconnect().catch((): void => {})
  })
  powerMonitor.on('resume', (): void => {
    void state.local?.resume().catch((): void => {})
  })
  await state.local.use((): void => {})
  diagnostics.mark('profile-ready')
  /** Main-owned native confirmation; renderer content can request but never synthesize or approve it. */
  const trustedConfirmation = createTrustedConfirmation(() => (state.window && !state.window.isDestroyed() ? state.window : undefined))
  state.createWindow = (): Promise<void> =>
    createMainWindow(state, {
      appIcon,
      documentUrl,
      rendererPath,
      devUrl,
      preloadPath,
      profileId: profile.profileId,
      trustedConfirmation,
      allowFakeModel,
      ...(options.registerHarnessIpc ? { registerHarnessIpc: options.registerHarnessIpc } : {}),
    })
  /** Background launch stays windowless while a tray or Dock recovery entry exists; otherwise fall back to a visible window. */
  const hasTray = !!state.tray && !state.tray.isDestroyed()
  const hasDock = process.platform === 'darwin' && !!app.dock?.isVisible()
  const windowless = background && !state.restoreRequested && (hasTray || hasDock)
  state.restoreRequested = false
  if (!windowless) {
    state.creatingWindow = state.createWindow().finally((): void => {
      state.creatingWindow = undefined
    })
    await state.creatingWindow
  }
  state.appState.send({ type: 'ready' })
  diagnostics.mark(windowless ? 'background-ready' : 'window-ready')
}

const createBootstrapDiagnostics = (state: DesktopRuntimeState): ReturnType<typeof createDiagnostics> =>
  createDiagnostics({
    appVersion: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    release: process.getSystemVersion(),
    versions: { electron: process.versions.electron, node: process.versions.node, chrome: process.versions.chrome },
    logDirectory: join(app.getPath('userData'), 'logs'),
    exporterStats: piExporterStatistics,
    state: () => ({
      appPhase: state.phase,
      runtimePhase: state.runtime?.status().phase ?? 'unavailable',
      profileReady: !!state.local,
      activeSchedules: state.local?.activeScheduleCount() ?? 0,
    }),
  })

const configureBootstrapLifecycle = (state: DesktopRuntimeState, profile: LocalIdentity, desktopSmoke: boolean): void => {
  process.on('SIGTERM', (): void => app.quit())
  process.on('SIGINT', (): void => app.quit())
  app.on('second-instance', (_event: Event, argv: string[]): void => {
    restoreWindow(state)
    if (hostProfile(argv).profileId !== profile.profileId) dialog.showErrorBox('请先退出当前 Profile', '退出 Twilight Harness 后，使用 --profile=<名称> 启动另一个本机 Profile。')
  })
  app.on('activate', (): void => restoreWindow(state))
  /** A destroyed renderer does not own application lifetime; tray/Dock can reconstruct it. */
  app.on('window-all-closed', (): void => {})
  installQuitFlow(state, { desktopSmoke })
}

const handleStartupFailure = (state: DesktopRuntimeState, diagnostics: ReturnType<typeof createDiagnostics>, desktopSmoke: boolean, error: unknown): void => {
  diagnostics.recordError({ domainCategory: 'internal', code: 'startup_failure', operation: 'app.startup' })
  console.error(error)
  if (!desktopSmoke) dialog.showErrorBox('Twilight Harness 启动失败', error instanceof Error ? error.message : '无法初始化桌面存储或 Runtime。')
  state.appState.send({ type: 'set-exit-code', code: 1 })
  app.quit()
}

/**
 * Compose one desktop entry with an explicit product or test execution policy.
 * Profile 和 Pi Runtime 由 main 持有，窗口关闭或重建不会结束它们；显式退出才排空写入并释放资源。
 */
export const bootstrapDesktop = (options: DesktopBootstrapOptions = {}): void => {
  const allowFakeModel = options.allowFakeModel === true
  const here = fileURLToPath(new URL('.', import.meta.url))
  const iconPlatform = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux'
  const appIcon = join(here, 'public', `icon-${iconPlatform}.png`)
  protocol.registerSchemesAsPrivileged([{ scheme: 'twilight-preview', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }])
  const testPath = process.argv.find((argument: string): boolean => argument.startsWith('--test-user-data='))?.slice('--test-user-data='.length)
  const desktopSmoke = process.argv.includes('--desktop-smoke')
  let openedAtLogin = false
  if (process.platform === 'darwin') {
    try {
      openedAtLogin = app.getLoginItemSettings().wasOpenedAtLogin
    } catch {
      openedAtLogin = false
    }
  }
  const background = launchInBackground(process.argv, openedAtLogin)
  const profile = hostProfile(process.argv)
  configureTestUserData(testPath, desktopSmoke)

  const locked = app.requestSingleInstanceLock()
  const launch = initializeLaunchProfile(app.getPath('userData'), profile, locked)
  if (launch.directory) app.setPath('sessionData', join(launch.directory, 'chromium'))
  const state = createDesktopRuntimeState()
  const diagnostics = createBootstrapDiagnostics(state)
  state.diagnostics = diagnostics
  diagnostics.mark('module-loaded')
  setIpcFailureObserver((kind, channel): void => diagnostics.recordIpcFailure(kind, channel))
  if (!locked) {
    app.exit(0)
    return
  }
  configureBootstrapLifecycle(state, profile, desktopSmoke)
  void app
    .whenReady()
    .then(() => startDesktop({ state, diagnostics, launch, options, profile, here, iconPlatform, appIcon, allowFakeModel, background }))
    .catch((error: unknown): void => handleStartupFailure(state, diagnostics, desktopSmoke, error))
}
