import { processMethods, runtimeResourceChannels } from '@workspace/shared/capabilities'
import { channels, profileMethods, quitChannels, quitMethods, windowVisibilityChannels, type ProfileSummary, type RuntimeStatus } from '@workspace/shared/shell'
import { app, BrowserWindow, ipcMain, nativeTheme, type Event } from 'electron'

import { registerBrowserIpc } from '../capabilities/browser/browser-ipc.ts'
import { registerMcpIpc } from '../capabilities/mcp/mcp-ipc.ts'
import { registerNativeIpc } from '../capabilities/native/native-ipc.ts'
import { registerSpeechIpc } from '../capabilities/speech/speech-ipc.ts'
import { verifyPiInputs } from '../execution/agent/pi-verifier.ts'
import { registerTaskIpc } from '../execution/control/task-ipc.ts'
import { registerResourceIpc } from '../resources/resource-ipc.ts'
import type { DesktopRuntimeState } from './lifecycle/desktop-state.ts'
import { quitOrder } from './lifecycle/registry.ts'
import { createIpcRegistration } from '../platform/ipc/ipc-registration.ts'
import { getWindowsSandboxSetupStatus, installWindowsSandbox, uninstallWindowsSandbox } from '../platform/sandbox/sandbox.ts'
import { registerLocalIpc } from './ipc/local-ipc.ts'
import { installWindowPolicy, shouldHideOnClose } from '../platform/electron/window-policy.ts'
import { mainWindowWebPreferences } from '../platform/electron/window-preferences.ts'
import { createQuitPreparation } from './quit-preparation.ts'
import { registerProfileConfirmation } from './profile-confirmation.ts'
import type { createTrustedConfirmation } from './trusted-confirmation.ts'

/** Test-harness-only window IPC hook; the returned disposer participates in normal window replacement and quit teardown. */
export type MainWindowHarnessIpc = (context: {
  controller: NonNullable<DesktopRuntimeState['local']>
  window: BrowserWindow
  documentUrl: string
  trustedConfirmation: ReturnType<typeof createTrustedConfirmation>
}) => () => void | Promise<void>

export interface MainWindowOptions {
  appIcon: string
  documentUrl: string
  rendererPath: string
  devUrl: string | undefined
  preloadPath: string
  profileId: string
  trustedConfirmation: ReturnType<typeof createTrustedConfirmation>
  allowFakeModel: boolean
  registerHarnessIpc?: MainWindowHarnessIpc | undefined
}

/** Send a value only to this application's live main window. */
export const publishWindow = (state: DesktopRuntimeState, channel: string, ...values: unknown[]): void => {
  if (state.window && !state.window.isDestroyed()) state.window.webContents.send(channel, ...values)
}

/** Restore the existing window without replacing its Runtime. */
export const restoreWindow = (state: DesktopRuntimeState, options: { allowQuitting?: boolean } = {}): void => {
  if (!state.window || state.window.isDestroyed()) {
    if (state.quitting && options.allowQuitting !== true) return
    if (!state.createWindow || state.creatingWindow) {
      state.restoreRequested = true
      return
    }
    state.creatingWindow = state.createWindow().finally((): void => {
      state.creatingWindow = undefined
    })
    return
  }
  if (state.window.isMinimized()) state.window.restore()
  state.window.show()
  state.window.webContents.send(windowVisibilityChannels.changed, true)
  state.window.focus()
}

/** Forward sanitized status only to our own live document. */
export const publishRuntimeStatus = (state: DesktopRuntimeState, status: RuntimeStatus): void => {
  if (status.phase === 'ready' && state.lastRuntimePhase !== 'ready' && !state.quitting) void state.local?.use((resources): void => resources.schedules?.requestDrive()).catch((): void => {})
  state.lastRuntimePhase = status.phase
  if (status.phase === 'failed') void state.local?.disconnect(true).catch((error: unknown): void => console.error('Runtime disconnect failed:', error))
  publishWindow(state, channels.changed, status)
}

/** Create the sandboxed renderer window after loading its persisted theme preference. */
const createMainWindowInstance = async (local: NonNullable<DesktopRuntimeState['local']>, options: MainWindowOptions): Promise<BrowserWindow> => {
  const theme = await local.use((resources) => resources.loadPreferences(resources.scope).preferences.theme ?? 'system')
  const dark = theme === 'dark' || (theme === 'system' && nativeTheme.shouldUseDarkColors)
  return new BrowserWindow({
    title: 'Twilight Harness',
    icon: options.appIcon,
    width: 1440,
    height: 900,
    minWidth: 640,
    minHeight: 480,
    show: true,
    backgroundColor: dark ? '#1c1c1e' : '#fdfdfd',
    webPreferences: mainWindowWebPreferences(options.preloadPath, theme),
  })
}

/** Hide only if the user retains a working recovery entry. */
const attachMainWindowClosePolicy = (state: DesktopRuntimeState, window: BrowserWindow): void => {
  window.on('close', (event: Event): void => {
    // Keep the recovery window alive while an exit checkpoint or failure dialog is pending.
    if (state.quitting && !state.finished) {
      event.preventDefault()
      return
    }
    if (shouldHideOnClose(state.quitting, !!state.tray && !state.tray.isDestroyed(), process.platform === 'darwin' && !!app.dock?.isVisible())) {
      event.preventDefault()
      window.hide()
      window.webContents.send(windowVisibilityChannels.changed, false)
    } else if (!state.quitting) {
      event.preventDefault()
      app.quit()
    }
  })
}

/** Register the per-window IPC domains and retain their exact reverse-disposal order. */
const registerWindowDomains = (
  state: DesktopRuntimeState,
  services: NonNullable<DesktopRuntimeState['services']>,
  local: NonNullable<DesktopRuntimeState['local']>,
  window: BrowserWindow,
  options: MainWindowOptions,
) => [
  registerProfileConfirmation(local, window, options.documentUrl, options.trustedConfirmation),
  registerNativeIpc(services.native, local, window, options.documentUrl, options.trustedConfirmation),
  registerSpeechIpc(services.speech, local, window, options.documentUrl),
  registerMcpIpc(local, window, options.documentUrl, options.trustedConfirmation, services.openExternal),
  registerResourceIpc(local, window, options.documentUrl, services.primaryRuntime, options.trustedConfirmation),
  registerBrowserIpc(local, window, options.documentUrl),
  registerLocalIpc(
    local,
    window,
    options.documentUrl,
    (taskId, version, attempt) => state.runtime?.taskStream(taskId, version, attempt) ?? null,
    (listener): (() => void) => state.runtime?.onTaskStream(listener) ?? ((): void => {}),
    options.trustedConfirmation,
    { allowFakeModel: options.allowFakeModel },
  ),
  registerTaskIpc(local, window, options.documentUrl, options.trustedConfirmation, { allowFakeModel: options.allowFakeModel }),
  ...(options.registerHarnessIpc ? [options.registerHarnessIpc({ controller: local, window, documentUrl: options.documentUrl, trustedConfirmation: options.trustedConfirmation })] : []),
]

/** Register window-owned status, process-output and profile queries. */
export const registerWindowCommands = (
  registration: ReturnType<typeof createIpcRegistration>,
  state: DesktopRuntimeState,
  services: NonNullable<DesktopRuntimeState['services']>,
  local: NonNullable<DesktopRuntimeState['local']>,
  options: MainWindowOptions,
): void => {
  const assertWindowOperational = (): void => {
    if (state.quitting || state.window?.isDestroyed()) throw new Error('Application is quitting')
  }
  /** Read the current status through an exact, authorized channel. */
  registration.noInput(channels.status, (): RuntimeStatus => {
    return state.runtime!.status()
  })
  registration.noInput(runtimeResourceChannels.status, () => services.primaryRuntime.status())
  registration.method(processMethods.getSandboxSupport, () => services.processes.support())
  registration.method(processMethods.getWindowsSandboxSetup, () => {
    assertWindowOperational()
    return getWindowsSandboxSetupStatus()
  })
  registration.method(processMethods.installWindowsSandbox, () => {
    assertWindowOperational()
    return installWindowsSandbox()
  })
  registration.method(processMethods.uninstallWindowsSandbox, () => {
    assertWindowOperational()
    return uninstallWindowsSandbox()
  })
  registration.method(processMethods.getProcessOutput, (input) =>
    local.use((resources) => {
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
    if (state.quitting) throw new Error('Application is quitting')
    return services.primaryRuntime.prepare()
  })
  registration.noInput(runtimeResourceChannels.cancel, () => services.primaryRuntime.cancel())
  /** Start only the fixed offline probe through an exact, authorized channel. */
  registration.noInput(channels.probe, (): void => {
    if (state.quitting) throw new Error('Application is quitting')
    state.runtime!.probe()
  })
  registration.method(profileMethods.getProfile, (): Promise<ProfileSummary> =>
    local.use((resources): ProfileSummary => ({
      id: options.profileId,
      hasApiKey: resources.models.view().providers.some((provider) => provider.hasKey),
    })),
  )
}

/** Replace only the sandboxed window and its sender bindings; main stores and Runtime outlive it. */
export const createMainWindow = async (state: DesktopRuntimeState, options: MainWindowOptions): Promise<void> => {
  await state.disposeWindowIpc()
  const services = state.services!
  if (!state.lifecycle.has('window-ipc')) state.lifecycle.register(quitOrder.windowIpcDispose, 'window-ipc', () => state.disposeWindowIpc())
  const local = state.local!
  const window = await createMainWindowInstance(local, options)
  state.window = window
  installWindowPolicy(window, { documentUrl: options.documentUrl, rendererPath: options.rendererPath, ...(options.devUrl !== undefined ? { devUrl: options.devUrl } : {}) })
  attachMainWindowClosePolicy(state, window)
  const registration = createIpcRegistration(ipcMain, window, options.documentUrl)
  const preparation = createQuitPreparation((request): void => window.webContents.send(quitChannels.changed, request))
  state.quitPreparation = preparation
  registration.method(quitMethods.completeQuitPreparation, preparation.complete)
  const disposeDomains = registerWindowDomains(state, services, local, window, options)
  state.disposeWindowIpc = async (): Promise<void> => {
    preparation.dispose()
    if (state.quitPreparation === preparation) state.quitPreparation = undefined
    registration.dispose()
    await Promise.all(disposeDomains.map((dispose) => dispose()))
  }
  registerWindowCommands(registration, state, services, local, options)
  await window.loadURL(options.documentUrl)
}
