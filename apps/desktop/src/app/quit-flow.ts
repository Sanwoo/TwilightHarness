import { app, dialog, type Event } from 'electron'

import type { DesktopRuntimeState } from './lifecycle/desktop-state.ts'
import { restoreWindow } from './main-window.ts'
import { shutdownWindowsSandboxSetup } from '../platform/sandbox/sandbox.ts'

const finalizeWindowsSandboxSetup = async (): Promise<void> => {
  if ((await shutdownWindowsSandboxSetup()) === 'terminated') console.warn('Cancelled an in-flight Windows sandbox setup operation during application quit')
}

const runQuitFinalizers = async (state: DesktopRuntimeState): Promise<void> => {
  try {
    await state.lifecycle.runFinalizers()
  } catch (error: unknown) {
    state.diagnostics?.recordError({ domainCategory: 'internal', code: 'quit_finalizer_failure', operation: 'app.quit' })
    console.error('Quit finalizer failed:', error)
  }
}

/** Ask for confirmation when enabled schedules would be silently interrupted by quitting. */
const confirmScheduledExit = async (state: DesktopRuntimeState, options: { desktopSmoke: boolean }): Promise<boolean> => {
  if (state.lifecycle.completedCount() !== 0 || options.desktopSmoke || !state.local) return true
  const active = state.local.activeScheduleCount()
  if (!active) return true
  restoreWindow(state, { allowQuitting: true })
  await state.creatingWindow?.catch((): void => {})
  const current = state.window
  const confirmationWindow = current && !current.isDestroyed() ? current : undefined
  if (!confirmationWindow) {
    // Fail closed; restoreRequested keeps the next activation able to surface the app.
    state.appState.send({ type: 'cancel-quit' })
    return false
  }
  // Parentless macOS message boxes block main's control heartbeat. Use a window sheet.
  const { response } = await dialog.showMessageBox(confirmationWindow, {
    type: 'question',
    title: '退出 Twilight Harness',
    message: `仍有 ${active} 个启用的日程。`,
    detail: '退出后日程不会运行；下次启动只补最新一次。',
    buttons: ['取消退出', '退出应用'],
    defaultId: 0,
    cancelId: 0,
  })
  if (response === 0) {
    state.appState.send({ type: 'cancel-quit' })
    return false
  }
  return true
}

/** Ask the renderer to finish current input before an ordered shutdown begins. */
const confirmQuitPreparation = async (state: DesktopRuntimeState): Promise<boolean> => {
  if (state.lifecycle.completedCount() !== 0 || !state.window || state.window.isDestroyed() || !state.quitPreparation) return true
  const result = await state.quitPreparation.prepare()
  if (result.status === 'blocked') {
    state.quitPreparation.cancel()
    state.appState.send({ type: 'cancel-quit' })
    restoreWindow(state, { allowQuitting: true })
    await dialog.showMessageBox(state.window!, { type: 'info', title: '当前输入尚未处理完成', message: result.message, buttons: ['返回应用'] })
    return false
  }
  if (result.status === 'failed') throw new Error(result.message || '退出前草稿保存未确认。')
  return true
}

/** Report a failed graceful exit and return whether forced cleanup should continue. */
const handleQuitFailure = async (state: DesktopRuntimeState, desktopSmoke: boolean, error: unknown): Promise<boolean> => {
  state.appState.send({ type: 'fail' })
  state.diagnostics?.recordError({ domainCategory: 'internal', code: 'quit_failure', operation: 'app.quit' })
  console.error('Graceful exit failed:', error)
  if (!desktopSmoke) {
    restoreWindow(state, { allowQuitting: true })
    await state.creatingWindow?.catch((): void => {})
    const parent = state.window && !state.window.isDestroyed() ? state.window : undefined
    const box = {
      type: 'error' as const,
      title: '尚未安全保存',
      message: '退出前的草稿或检查点保存失败或超时。',
      detail: '取消会停止退出；重试会再次等待保存；强制退出会丢弃未确认步骤，下次仅恢复最近快照。',
      buttons: ['取消', '重试保存并退出', '强制退出'],
      defaultId: 0,
      cancelId: 0,
    }
    const { response } = parent ? await dialog.showMessageBox(parent, box) : await dialog.showMessageBox(box)
    if (response !== 2) {
      state.quitPreparation?.cancel()
      state.appState.send({ type: 'cancel-quit' })
      if (response === 1) app.quit()
      return false
    }
  } else if (state.exitCode === 0) state.appState.send({ type: 'set-exit-code', code: 1 })
  await state.runtime?.forceStop()
  await state.services?.native?.suspend()
  await state.services?.processes?.close()
  return true
}

/** Keep Runtime alive until an explicit application quit; resumable releases never close a store twice. */
export const installQuitFlow = (state: DesktopRuntimeState, options: { desktopSmoke: boolean }): void => {
  app.on('before-quit', (event: Event): void => {
    if (state.finished) return
    event.preventDefault()
    if (state.quitting) return
    state.appState.send({ type: 'quit-begin' })
    /** Release Runtime and tray before ending the main process. */
    void (async (): Promise<void> => {
      try {
        if (!(await confirmScheduledExit(state, options))) return
        if (!(await confirmQuitPreparation(state))) return
        state.appState.send({ type: 'drain' })
        await state.lifecycle.run()
      } catch (error: unknown) {
        if (!(await handleQuitFailure(state, options.desktopSmoke, error))) return
      }
      await finalizeWindowsSandboxSetup()
      await runQuitFinalizers(state)
      state.tray?.destroy()
      state.appState.send({ type: 'exit' })
      app.exit(state.exitCode)
    })()
  })
}
