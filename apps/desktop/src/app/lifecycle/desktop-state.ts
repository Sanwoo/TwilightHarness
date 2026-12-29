/**
 * Module: app/lifecycle/desktop-state
 * Responsibility: shared mutable desktop runtime state and read-only lifecycle views.
 * Boundary: composes window, runtime, profile and service references for app entrypoints.
 */
import type { BrowserWindow, Tray } from 'electron'

import type { RuntimeHost } from '../../execution/runtime/runtime-process-host.ts'
import type { RuntimeStatus } from '@workspace/shared/shell'
import type { createQuitPreparation } from '../quit-preparation.ts'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import type { MainServices } from '../main-services.ts'
import type { Diagnostics } from '../diagnostics.ts'
import { createLifecycleRegistry, type LifecycleRegistry } from './registry.ts'
import { createAppStateMachine, type AppPhase, type AppStateMachine } from './app-state-machine.ts'

/** Shared runtime handles and read-only lifecycle views used by window, recovery and quit flows. */
export interface DesktopRuntimeState {
  window?: BrowserWindow
  createWindow?: () => Promise<void>
  creatingWindow?: Promise<void> | undefined
  restoreRequested?: boolean | undefined
  tray?: Tray
  runtime?: RuntimeHost
  readonly phase: AppPhase
  readonly quitting: boolean
  readonly finished: boolean
  readonly exitCode: number
  appState: AppStateMachine
  diagnostics?: Diagnostics
  quitPreparation?: ReturnType<typeof createQuitPreparation> | undefined
  disposeWindowIpc: () => Promise<void>
  local?: ProfileController
  lifecycle: LifecycleRegistry
  services?: MainServices
  lastRuntimePhase?: RuntimeStatus['phase']
}

/** Mutable application services shared by the window, recovery and quit modules. */
export const createDesktopRuntimeState = (): DesktopRuntimeState => {
  const appState = createAppStateMachine()
  return {
    appState,
    get phase() {
      return appState.phase
    },
    get quitting() {
      return appState.quitting
    },
    get finished() {
      return appState.finished
    },
    get exitCode() {
      return appState.exitCode
    },
    disposeWindowIpc: () => Promise.resolve(),
    lifecycle: createLifecycleRegistry(),
  }
}
