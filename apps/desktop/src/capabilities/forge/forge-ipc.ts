import type { ForgeScope } from '@workspace/shared'
import { forgeChannels, forgeMethods, forgeReferenceUrl } from '@workspace/shared/capabilities'
import { ipcMain, type BrowserWindow } from 'electron'

import type { TrustedConfirmation } from '../../app/authorization-policy.ts'
import { isTrustedDocument } from '../../app/policy.ts'
import type { ProfileController } from '../../app/profile-controller.ts'
import { createIpcRegistration } from '../../app/ipc/ipc-registration.ts'
import { actForgeGuarded } from '../../app/privileged-actions.ts'
import { forgeFailure } from './forge-cli.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import type { Forge } from './forge-service.ts'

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

export const registerForgeIpc = (controller: ProfileController, window: BrowserWindow, url: string, trusted: TrustedConfirmation): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  const watches = new Map<string, ForgeScope>()
  let subscribed: Forge | undefined
  let unsubscribe: (() => void) | undefined
  let disposed = false
  const service = async (): Promise<Forge> => {
    const forge = await controller.use((resources) => {
      if (!resources.forge) throw new Error('Forge execution host unavailable')
      return resources.forge
    })
    if (!disposed && subscribed !== forge) {
      unsubscribe?.()
      subscribed = forge
      unsubscribe = forge.subscribe(() => {
        if (!window.isDestroyed() && !window.webContents.isDestroyed() && isTrustedDocument(window.webContents.getURL(), url)) window.webContents.send(forgeChannels.changed)
      })
    }
    return forge
  }
  const checked = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work()
    } catch (error: unknown) {
      // CLI diagnostics and backend causes never cross the Renderer boundary.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(error instanceof LocalOperationError ? error.message : forgeFailure(error).message)
    }
  }
  registration.method(forgeMethods.watchForge, (input) =>
    checked(async () => {
      const result = await (await service()).watch(input)
      if (input.active) watches.set(input.watchId, input)
      else watches.delete(input.watchId)
      return result
    }),
  )
  registration.method(forgeMethods.refreshForge, (input) => checked(async () => (await service()).refresh(input)))
  registration.method(forgeMethods.bindForge, (input) => checked(async () => (await service()).bind(input)))
  registration.method(forgeMethods.actForge, (input) =>
    checked(async () => {
      const reference = await controller.use((resources) => {
        resources.assertScope(input)
        return currentForgeReference(resources.conversations.findById(input.conversationId), input.projectId, input.bindingId)
      })
      const forge = await service()
      return actForgeGuarded(forge, trusted, input, reference)
    }),
  )
  registration.method(forgeMethods.readForgeDiff, (input) => checked(async () => (await service()).diff(input)))
  registration.method(forgeMethods.readForgeFile, (input) => checked(async () => (await service()).file(input)))
  const release = (): void => {
    watches.forEach((scope, watchId) => {
      void service()
        .then((forge) => forge.watch({ ...scope, watchId, active: false }))
        .catch(() => {})
    })
    watches.clear()
  }
  const navigating = (_event: Electron.Event, _url: string, inPlace: boolean, mainFrame: boolean): void => {
    if (mainFrame && !inPlace) release()
  }
  window.webContents.on('did-start-navigation', navigating)
  window.webContents.on('render-process-gone', release)
  window.webContents.on('destroyed', release)
  return () => {
    disposed = true
    registration.dispose()
    release()
    unsubscribe?.()
    if (!window.isDestroyed()) {
      window.webContents.removeListener('did-start-navigation', navigating)
      window.webContents.removeListener('render-process-gone', release)
      window.webContents.removeListener('destroyed', release)
    }
  }
}
