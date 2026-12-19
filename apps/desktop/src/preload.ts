/// <reference lib="dom" />

import { pluginChannels } from '@workspace/shared/capabilities'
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
} from './app/ipc/declarative-preload.ts'
import { nativeBridge } from './capabilities/native/native-preload.ts'
import { teamBridge } from './sessions/agent-team-preload.ts'

import { forgeBridge } from './capabilities/forge/forge-preload.ts'
import { speechBridge } from './capabilities/speech/speech-preload.ts'

import { Type } from 'typebox'
import { modelBridge } from './execution/models/model-preload.ts'
import { skillBridge } from './extensions/skills/skill-preload.ts'

import { runtimeResourcesBridge } from './resources/runtime-resources-preload.ts'

import { chatBridge } from './sessions/chat-preload.ts'

import { contextBridge, ipcRenderer } from 'electron'
import { localBridge } from './app/ipc/local-preload.ts'
import { validatedNoInput, validatedSubscribe } from './platform/ipc/preload-invoke.ts'
import { onTaskStream } from './sessions/task-stream-preload.ts'
import { quitBridge } from './app/ipc/quit-preload.ts'

// Preload may run in child frames; only the trusted main frame receives the bridge.
if (process.isMainFrame) {
  if (!process.sandboxed || !process.contextIsolated) throw new Error('Preload requires sandbox and context isolation')

  const initialTheme = process.argv.findLast((argument) => argument.startsWith('--twilight-theme='))?.slice('--twilight-theme='.length)
  const theme = initialTheme === 'light' || initialTheme === 'dark' ? initialTheme : 'system'
  // Seed the root before styles or the renderer bundle can paint the wrong background.
  const seedTheme = (): boolean => {
    const root = document.documentElement
    if (!root) return false
    const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    root.classList.toggle('dark', dark)
    root.dataset.theme = theme
    root.style.colorScheme = dark ? 'dark' : 'light'
    return true
  }
  if (!seedTheme()) {
    const observer = new MutationObserver(() => {
      if (seedTheme()) observer.disconnect()
    })
    observer.observe(document, { childList: true })
  }

  // window.harness 是 Renderer 的桌面能力入口；只组合固定方法，不暴露任意 channel 或 ipcRenderer。
  // 方法的输入、输出契约在 shared 中定义，main 仍需核验调用来源和本次操作的实际权限。
  const bridge: DesktopBridge = {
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
    onPluginsChanged: validatedSubscribe(pluginChannels.changed, () => undefined),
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
    startProbe: validatedNoInput(channels.probe, Type.Void()),
    /** Subscribe to validated status values and return an exact unsubscribe. */
    onStatus: validatedSubscribe(channels.changed, (value) => parseStatus(value)),
  }

  contextBridge.exposeInMainWorld('harness', Object.freeze(bridge))
}
