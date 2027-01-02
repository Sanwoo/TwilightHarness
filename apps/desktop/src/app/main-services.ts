import { nativeChannels, runtimeResourceChannels, speechChannels } from '@workspace/shared/capabilities'
import { join } from 'node:path'
import { shell } from 'electron'
import { installOutboundProxy, outboundProxyEnvironment, resolveOutboundProxy } from '../platform/network/outbound-proxy.ts'
import { configureBrowserBinary } from '../capabilities/browser/browser-binary.ts'
import { openNativeService, type NativeService } from '../capabilities/native/native-service.ts'
import { openSpeechService, type SpeechService } from '../capabilities/speech/speech-service.ts'
import { openPluginManager, type PluginManager } from '../extensions/plugins/plugin-manager.ts'
import { registerPluginManagerTool } from '../extensions/plugins/plugin-tools.ts'
import { createRuntimeResolver, type RuntimeResolver } from '../platform/primary-runtime/runtime-resolver.ts'
import { createProcessHost, type ProcessHost } from '../platform/process/process-host.ts'
import type { RuntimeProbeStorage } from '../storage/runtime-probe-checkpoints.ts'
import { openRuntimeProbeStorage } from '../storage/runtime-probe-store.ts'
import { createBuiltinPlugins, type PluginRuntime } from './plugin-runtime.ts'
import type { Diagnostics } from './diagnostics.ts'
import { quitOrder, type LifecycleRegistry } from './lifecycle/registry.ts'

export interface MainServices {
  pluginRuntime: PluginRuntime
  primaryRuntime: RuntimeResolver
  processes: ProcessHost
  native: NativeService
  speech: SpeechService
  plugins: PluginManager
  openExternal: (url: string) => Promise<void>
  releasePluginTool: () => void
  storage: RuntimeProbeStorage
}

export interface MainServicesOptions {
  profileDirectory: string
  userData: string
  packaged: boolean
  resourcesPath: string
  primaryRuntimeSource: string
  manifestPin: string
  publish: (channel: string, ...values: unknown[]) => void
  lifecycle: LifecycleRegistry
  diagnostics?: Diagnostics | undefined
  beforeStorage?: () => void
}

/** Main-owned service creation and teardown are declared together here in one ordered lifecycle table. */
export const startMainServices = async (options: MainServicesOptions): Promise<MainServices> => {
  const { lifecycle, publish } = options
  const closeOutboundProxy = await installOutboundProxy(
    resolveOutboundProxy(outboundProxyEnvironment(), (issue): void => {
      options.diagnostics?.recordError({
        domainCategory: 'platform',
        code: `proxy_${issue.reason}`,
        operation: `outbound_proxy.${issue.variable}`,
      })
    }),
  )
  lifecycle.registerFinalizer('outbound-proxy', closeOutboundProxy)

  const pluginRuntime = createBuiltinPlugins()
  const { registry: toolRegistry, builtin } = pluginRuntime
  lifecycle.register(quitOrder.pluginHostDispose, 'plugin-host-dispose', () => builtin.dispose())
  if (options.packaged) configureBrowserBinary(options.resourcesPath)
  const primaryRuntime = createRuntimeResolver({
    source: options.primaryRuntimeSource,
    manifestPin: options.manifestPin,
    directory: join(options.profileDirectory, 'runtime'),
    publish: (status): void => publish(runtimeResourceChannels.changed, status),
  })
  lifecycle.register(quitOrder.primaryRuntimeClose, 'primary-runtime-close', () => primaryRuntime.close())
  lifecycle.register(quitOrder.primaryRuntimeCancel, 'primary-runtime-cancel', () => primaryRuntime.cancel())
  const processes = createProcessHost(primaryRuntime, { profileDirectory: options.profileDirectory })
  lifecycle.register(quitOrder.processesClose, 'processes-close', () => processes.close())
  const native = openNativeService({
    directory: options.profileDirectory,
    processes,
    changed: (): void => publish(nativeChannels.changed),
  })
  lifecycle.register(quitOrder.nativeClose, 'native-close', () => native.close())
  const speech = await openSpeechService({
    directory: options.profileDirectory,
    userData: options.userData,
    processes,
    publish: (status): void => publish(speechChannels.changed, status),
  })
  lifecycle.register(quitOrder.speechClose, 'speech-close', () => speech.close())
  const openExternal = (url: string): Promise<void> => shell.openExternal(url)
  const plugins = await openPluginManager({
    directory: options.profileDirectory,
    trustedSkills: pluginRuntime.trustedSkills,
    openExternal,
  })
  lifecycle.register(quitOrder.pluginsClose, 'plugins-close', () => plugins.close())
  const releasePluginTool = registerPluginManagerTool(toolRegistry)
  lifecycle.register(quitOrder.pluginToolRelease, 'plugin-tool-release', () => releasePluginTool())
  options.beforeStorage?.()
  const storage = await openRuntimeProbeStorage(options.profileDirectory)
  lifecycle.register(quitOrder.storageDrain, 'storage-drain', () => storage.drain())
  return { pluginRuntime, primaryRuntime, processes, native, speech, plugins, openExternal, releasePluginTool, storage }
}
