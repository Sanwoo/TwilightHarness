/**
 * Module: extensions/plugins/plugin-ipc-guards
 * Responsibility: scope checks, trusted-window availability, lifecycle detaching and public plugin error mapping.
 * Boundary: Electron window/session guards for plugin IPC; never exposes backend causes to the renderer.
 */
import type { BrowserWindow } from 'electron'
import type { ProfileScopeResources } from '../../kernel/contracts/profile.ts'
import { isTrustedDocument } from '../../platform/electron/window-policy.ts'
import { LocalOperationError, OperationCancelledError } from '../../kernel/errors/domain-error.ts'

/** Reusable guards shared by plugin management and settings IPC handlers. */
export interface PluginIpcGuards {
  check: (resources: Pick<ProfileScopeResources, 'scope'>, input: { scopeId: string; generation: string }) => void
  available: () => boolean
  attachLifecycle: (lifecycle: AbortController) => () => void
  publicPluginError: (error: unknown, lifecycle: AbortController) => LocalOperationError
}

/** Create window-bound availability, navigation cancellation and public error helpers. */
export const createPluginIpcGuards = (window: BrowserWindow, url: string): PluginIpcGuards => {
  const contents = window.webContents
  const check = (resources: Pick<ProfileScopeResources, 'scope'>, input: { scopeId: string; generation: string }): void => {
    if (resources.scope.scopeId !== input.scopeId || resources.scope.generation !== input.generation) throw new LocalOperationError('插件设置对应的工作区已变化，请刷新后重试。')
  }
  const available = (): boolean => !window.isDestroyed() && !contents.isDestroyed() && isTrustedDocument(contents.getURL(), url)
  const attachLifecycle = (lifecycle: AbortController): (() => void) => {
    const cancel = (): void => lifecycle.abort()
    const navigating = (_event: Electron.Event, _url: string, inPlace: boolean, mainFrame: boolean): void => {
      if (mainFrame && !inPlace) cancel()
    }
    window.once('closed', cancel)
    contents.once('destroyed', cancel)
    contents.on('render-process-gone', cancel)
    contents.on('did-start-navigation', navigating)
    return (): void => {
      if (!window.isDestroyed()) window.removeListener('closed', cancel)
      if (!contents.isDestroyed()) {
        contents.removeListener('destroyed', cancel)
        contents.removeListener('render-process-gone', cancel)
        contents.removeListener('did-start-navigation', navigating)
      }
    }
  }
  const publicPluginError = (error: unknown, lifecycle: AbortController): LocalOperationError => {
    if (lifecycle.signal.aborted || error instanceof OperationCancelledError) return new LocalOperationError('操作已取消。', { cause: error })
    const message =
      error instanceof Error
        ? error.message
        : typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string'
          ? error.message
          : '插件操作失败，请刷新插件目录后重试。'
    return new LocalOperationError(message, { cause: error })
  }
  return { check, available, attachLifecycle, publicPluginError }
}
