/**
 * Module: app/ipc/desktop-preload
 * Responsibility: compose the product DesktopBridge, seed the initial theme and allow the test harness preload to extend one frozen bridge.
 * Boundary: Electron preload composition; exposes named operations only and never raw ipcRenderer channels.
 */
import { builtinChannels, pluginChannels } from '@workspace/shared/capabilities'
import { channels, parseStatus, type DesktopBridge, type RuntimeStatus } from '@workspace/shared/shell'
import {
  browserBridge,
  jobBridge,
  mcpBridge,
  operationApprovalBridge,
  pluginBridge,
  processBridge,
  profileBridge,
  resourceBridge,
  scheduleBridge,
  sessionBridge,
  taskBridge,
  webBridge,
  workbenchBridge,
  workflowBridge,
  worktreeBridge,
} from './declarative-preload.ts'
import { nativeBridge } from '../../capabilities/native/native-preload.ts'
import { teamBridge } from '../../sessions/agent-team-preload.ts'
import { forgeBridge } from '../../capabilities/forge/forge-preload.ts'
import { speechBridge } from '../../capabilities/speech/speech-preload.ts'
import { Void } from 'typebox'
import { modelBridge } from '../../execution/models/model-preload.ts'
import { skillBridge } from '../../extensions/skills/skill-preload.ts'
import { runtimeResourcesBridge } from '../../resources/runtime-resources-preload.ts'
import { chatBridge } from '../../sessions/chat-preload.ts'
import { ipcRenderer } from 'electron'
import { localBridge } from './local-preload.ts'
import { validatedNoInput, validatedSubscribe } from '../../platform/ipc/preload-invoke.ts'
import { onTaskStream } from '../../sessions/task-stream-preload.ts'
import { quitBridge } from './quit-preload.ts'

/** Seed the root before styles or the renderer bundle can paint the wrong background. */
export const seedPreloadTheme = (theme: 'light' | 'dark' | 'system'): void => {
  const seed = (): boolean => {
    const root = document.documentElement
    if (!root) return false
    const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    root.classList.toggle('dark', dark)
    root.dataset.theme = theme
    root.style.colorScheme = dark ? 'dark' : 'light'
    return true
  }
  if (seed()) return
  const observer = new MutationObserver((): void => {
    if (seed()) observer.disconnect()
  })
  observer.observe(document, { childList: true })
}

/** Build the fixed named-method bridge; an explicit extension is reserved for the out-of-product test harness preload. */
export const createDesktopBridge = (extension: Partial<DesktopBridge> = {}): DesktopBridge => {
  const initialTheme = process.argv.findLast((argument) => argument.startsWith('--twilight-theme='))?.slice('--twilight-theme='.length)
  const theme = initialTheme === 'light' || initialTheme === 'dark' ? initialTheme : 'system'
  // window.harness 是 Renderer 的桌面能力入口；只组合固定方法，不暴露任意 channel 或 ipcRenderer。
  // 方法的输入、输出契约在 shared 中定义，main 仍需核验调用来源和本次操作的实际权限。
  return {
    ...quitBridge,
    initialTheme: theme,
    ...nativeBridge,
    ...speechBridge,
    ...teamBridge,
    ...forgeBridge,
    ...workbenchBridge,
    ...pluginBridge,
    ...operationApprovalBridge,
    ...processBridge,
    ...worktreeBridge,
    ...workflowBridge,
    ...profileBridge,
    ...jobBridge,
    ...scheduleBridge,
    ...runtimeResourcesBridge,
    onBuiltinChanged: validatedSubscribe(builtinChannels.changed, () => undefined),
    onPluginManagerChanged: validatedSubscribe(pluginChannels.managerChanged, () => undefined),
    ...modelBridge,
    ...webBridge,
    ...mcpBridge,
    ...skillBridge,
    ...resourceBridge,
    ...browserBridge,
    ...chatBridge,
    ...sessionBridge,
    ...localBridge,
    onTaskStream,
    ...taskBridge,
    /** Read validated Runtime status; accepts no channel or payload. */
    getStatus: async (): Promise<RuntimeStatus> => parseStatus(await ipcRenderer.invoke(channels.status)),
    /** Start the fixed local checkpoint probe; accepts no executable input. */
    startProbe: validatedNoInput(channels.probe, Void()),
    /** Subscribe to validated status values and return an exact unsubscribe. */
    onStatus: validatedSubscribe(channels.changed, (value) => parseStatus(value)),
    ...extension,
  }
}
