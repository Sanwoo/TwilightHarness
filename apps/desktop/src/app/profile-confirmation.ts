/**
 * Module: app/profile-confirmation
 * Responsibility: Profile-owned trusted confirmation channel bound to the live main window.
 * Boundary: delegates dialog ownership, serialization and cancellation to the injected TrustedConfirmation.
 */
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { BrowserWindow } from 'electron'
import type { ProfileController } from '../kernel/contracts/controller.ts'
import type { ProfileConfirmation, ProfileScopePort } from '../kernel/contracts/profile.ts'
import type { TrustedConfirmation, TrustedConfirmationRequest } from '../kernel/policy/index.ts'
import { isTrustedDocument } from '../platform/electron/window-policy.ts'

/** Window-owned confirmation surface attached to one Profile. */
export interface ProfileConfirmationBinding {
  trusted: TrustedConfirmation
  available: () => boolean
}

/** Internal channel operations used by window wiring and Profile lifecycle hooks. */
export interface ProfileConfirmationChannel extends ProfileConfirmation {
  attach: (binding: ProfileConfirmationBinding) => () => void
  attached: () => boolean
  /** Abort pending prompts and keep the channel closed until the next Profile activation rebinds it. */
  suspend: () => void
  /** Abort pending prompts; detach the surface only when the Profile/window is releasing. */
  cancel: (detach?: boolean) => void
}

const channels = new WeakMap<ProfileScopePort['scope'], ProfileConfirmationChannel>()

interface ProfileConfirmationSurface {
  trusted: TrustedConfirmation
  available: () => boolean
  channel: ProfileConfirmationChannel | undefined
  release: (() => void) | undefined
  disposed: boolean
}

const surfaces = new WeakMap<Pick<ProfileController, 'use'>, ProfileConfirmationSurface>()

const createProfileConfirmationChannel = (resources: ProfileScopePort): ProfileConfirmationChannel => {
  let attachment: { binding: ProfileConfirmationBinding } | undefined
  let suspended = false
  const pending = new Set<AbortController>()

  const abortPending = (): void => {
    for (const controller of pending) controller.abort()
    pending.clear()
  }

  const attach = (next: ProfileConfirmationBinding): (() => void) => {
    // Replacing a binding invalidates every prompt started against the previous window/generation.
    if (attachment) abortPending()
    suspended = false
    const token = { binding: next }
    attachment = token
    return (): void => {
      if (attachment !== token) return
      attachment = undefined
      abortPending()
    }
  }

  const cancel = (detach = false): void => {
    if (detach) attachment = undefined
    abortPending()
  }

  const suspend = (): void => {
    suspended = true
    attachment = undefined
    abortPending()
  }

  const currentScope = (): LocalScopeInput => ({ ...resources.scope })
  const scopeCurrent = (scope: LocalScopeInput): boolean => {
    try {
      resources.assertScope(scope)
      return true
    } catch {
      // Expired scope/generation, recovery and released stores fail closed.
      return false
    }
  }
  const surfaceAvailable = (surface: ProfileConfirmationBinding): boolean => {
    try {
      return surface.available()
    } catch {
      // A broken window surface is unavailable and must never open a prompt.
      return false
    }
  }
  const available = (): boolean => {
    const current = attachment
    return !suspended && current !== undefined && scopeCurrent(currentScope()) && surfaceAvailable(current.binding)
  }
  const confirm = async (request: TrustedConfirmationRequest, options: { signal?: AbortSignal } = {}): Promise<boolean> => {
    const current = attachment
    const scope = currentScope()
    if (suspended || !current || options.signal?.aborted || !scopeCurrent(scope) || !surfaceAvailable(current.binding)) return false
    const abort = new AbortController()
    pending.add(abort)
    const signal = options.signal ? AbortSignal.any([options.signal, abort.signal]) : abort.signal
    let approved: boolean
    try {
      approved = await current.binding.trusted.confirm(request, { signal })
    } catch {
      // Confirmation failure or dialog rejection never grants authority.
      approved = false
    } finally {
      pending.delete(abort)
    }
    // A prompt answered after window replacement, suspension, detachment or a generation change cannot approve.
    return approved && !signal.aborted && !suspended && attachment === current && scopeCurrent(scope) && surfaceAvailable(current.binding)
  }
  return { confirm, available, attach, attached: () => attachment !== undefined, suspend, cancel }
}

/** Resolve the channel shared by one opened Profile scope (stable across generation reconciliation). */
export const profileConfirmation = (resources: ProfileScopePort): ProfileConfirmationChannel => {
  const existing = channels.get(resources.scope)
  if (existing) return existing
  const channel = createProfileConfirmationChannel(resources)
  channels.set(resources.scope, channel)
  return channel
}

/** Cancel pending Profile confirmations; detach on close/switch/exit without recreating an unopened channel. */
export const cancelProfileConfirmation = (resources: Pick<ProfileScopePort, 'scope'>, detach = false): void => {
  channels.get(resources.scope)?.cancel(detach)
}

/** Fail closed while a Profile is suspended/disconnected until the next activation rebinds the window surface. */
export const suspendProfileConfirmation = (resources: Pick<ProfileScopePort, 'scope'>): void => {
  channels.get(resources.scope)?.suspend()
}

const detachSurface = (surface: ProfileConfirmationSurface): void => {
  surface.disposed = true
  surface.release?.()
  surface.release = undefined
  surface.channel = undefined
}

const attachSurface = (surface: ProfileConfirmationSurface, resources: ProfileScopePort): void => {
  if (surface.disposed) return
  const channel = profileConfirmation(resources)
  if (surface.channel === channel && channel.attached()) return
  const release = channel.attach({ trusted: surface.trusted, available: surface.available })
  if (surface.disposed) {
    release()
    return
  }
  surface.channel = channel
  surface.release = release
}

/** Rebind the retained live window surface to resources opened/activated/recovered by this controller. */
export const bindProfileConfirmation = (controller: Pick<ProfileController, 'use'>, resources: ProfileScopePort): void => {
  const surface = surfaces.get(controller)
  if (surface) attachSurface(surface, resources)
}

/** Attach the live main-window trusted confirmation surface to the Profile while its IPC is registered. */
export const registerProfileConfirmation = (controller: Pick<ProfileController, 'use'>, window: BrowserWindow, url: string, trusted: TrustedConfirmation): (() => Promise<void>) => {
  let disposed = false
  const available = (): boolean => !disposed && !window.isDestroyed() && !window.webContents.isDestroyed() && isTrustedDocument(window.webContents.getURL(), url)
  let disposal: Promise<void> | undefined
  const surface: ProfileConfirmationSurface = { trusted, available, channel: undefined, release: undefined, disposed: false }
  const previous = surfaces.get(controller)
  if (previous) detachSurface(previous)
  surfaces.set(controller, surface)
  const onUnavailable = (): void => {
    void dispose()
  }
  const dispose = (): Promise<void> => {
    if (disposal) return disposal
    disposed = true
    if (surfaces.get(controller) === surface) surfaces.delete(controller)
    detachSurface(surface)
    if (!window.isDestroyed()) {
      window.removeListener('closed', onUnavailable)
      window.webContents.removeListener('destroyed', onUnavailable)
    }
    return (disposal = attached)
  }
  // A rejection (for example while the Profile is suspended/quitting) keeps the surface registered so the next activation retries.
  const attached = controller
    .use((resources) => {
      if (disposed || surface.disposed || surfaces.get(controller) !== surface) return
      attachSurface(surface, resources)
    })
    .catch((): void => {})
  if (!window.isDestroyed()) {
    window.once('closed', onUnavailable)
    window.webContents.once('destroyed', onUnavailable)
  }
  return dispose
}
