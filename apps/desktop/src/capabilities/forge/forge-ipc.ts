import { type ForgeScope, forgeChannels, forgeMethods, forgeReferenceUrl } from '@workspace/shared/capabilities'
import { ipcMain, type BrowserWindow } from 'electron'

import type { TrustedConfirmation } from '../../kernel/policy/index.ts'
import { isTrustedDocument } from '../../platform/electron/window-policy.ts'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { actForgeGuarded } from '../../app/privileged-actions/index.ts'
import { forgeFailure } from './forge-cli.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'
import type { Forge } from './forge-service.ts'

type ForgeRegistration = ReturnType<typeof createIpcRegistration>

interface ForgeIpcState {
  watches: Map<string, ForgeScope>
  disposed: boolean
  subscribed?: Forge
  unsubscribe?: () => void
  service: () => Promise<Forge>
}

/** Only the current binding may supply the PR URL shown in the trusted confirmation. */
export const currentForgeReference = (
  conversation: { projectId: string; forge?: { bindings: { id: string; ref: Parameters<typeof forgeReferenceUrl>[0] | null }[] } } | undefined,
  projectId: string,
  bindingId: string,
): string | undefined => {
  if (!conversation || conversation.projectId !== projectId) return undefined
  const current = conversation.forge?.bindings.at(-1)
  return current?.id === bindingId && current.ref ? forgeReferenceUrl(current.ref) : undefined
}

const createForgeState = (controller: ProfileController, window: BrowserWindow, url: string): ForgeIpcState => {
  const state: ForgeIpcState = {
    watches: new Map(),
    disposed: false,
    service: async (): Promise<Forge> => {
      const forge = await controller.use((resources) => {
        if (!resources.forge) throw new Error('Forge execution host unavailable')
        return resources.forge
      })
      if (!state.disposed && state.subscribed !== forge) {
        state.unsubscribe?.()
        state.subscribed = forge
        state.unsubscribe = forge.subscribe(() => {
          if (!window.isDestroyed() && !window.webContents.isDestroyed() && isTrustedDocument(window.webContents.getURL(), url)) window.webContents.send(forgeChannels.changed)
        })
      }
      return forge
    },
  }
  return state
}

const registerForgeMethods = (registration: ForgeRegistration, controller: ProfileController, trusted: TrustedConfirmation, state: ForgeIpcState): void => {
  registration.method(forgeMethods.watchForge, async (input) => {
    const result = await (await state.service()).watch(input)
    if (input.active) state.watches.set(input.watchId, input)
    else state.watches.delete(input.watchId)
    return result
  })
  registration.method(forgeMethods.refreshForge, async (input) => (await state.service()).refresh(input))
  registration.method(forgeMethods.bindForge, async (input) => (await state.service()).bind(input))
  registration.method(forgeMethods.actForge, async (input) => {
    const reference = await controller.use((resources) => {
      resources.assertScope(input)
      return currentForgeReference(resources.conversations.findById(input.conversationId), input.projectId, input.bindingId)
    })
    const forge = await state.service()
    return actForgeGuarded(forge, trusted, input, reference)
  })
  registration.method(forgeMethods.readForgeDiff, async (input) => (await state.service()).diff(input))
  registration.method(forgeMethods.readForgeFile, async (input) => (await state.service()).file(input))
}

const releaseForgeWatches = (state: ForgeIpcState): void => {
  state.watches.forEach((scope, watchId) => {
    void state
      .service()
      .then((forge) => forge.watch({ ...scope, watchId, active: false }))
      .catch(() => {})
  })
  state.watches.clear()
}

export const registerForgeIpc = (controller: ProfileController, window: BrowserWindow, url: string, trusted: TrustedConfirmation): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url, {
    fallback: 'Forge 操作失败，请刷新状态后重试。',
    // CLI diagnostics and backend causes never cross the Renderer boundary.
    message: (error) => (error instanceof LocalOperationError ? error.message : forgeFailure(error).message),
  })
  const state = createForgeState(controller, window, url)
  registerForgeMethods(registration, controller, trusted, state)
  const release = (): void => releaseForgeWatches(state)
  const navigating = (_event: Electron.Event, _url: string, inPlace: boolean, mainFrame: boolean): void => {
    if (mainFrame && !inPlace) release()
  }
  window.webContents.on('did-start-navigation', navigating)
  window.webContents.on('render-process-gone', release)
  window.webContents.on('destroyed', release)
  return () => {
    state.disposed = true
    registration.dispose()
    release()
    state.unsubscribe?.()
    if (!window.isDestroyed()) {
      window.webContents.removeListener('did-start-navigation', navigating)
      window.webContents.removeListener('render-process-gone', release)
      window.webContents.removeListener('destroyed', release)
    }
  }
}
