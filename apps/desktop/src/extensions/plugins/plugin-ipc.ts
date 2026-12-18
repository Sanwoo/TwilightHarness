import { pluginChannels, pluginMethods, SkillRootsSchema, type PluginInspection } from '@workspace/shared/capabilities'
import { canonicalJson, parseDto } from '@workspace/shared/common'
import { ipcMain, type BrowserWindow } from 'electron'
import { builtinPluginSettingChange, pluginBuildConfirmation, type TrustedConfirmation } from '../../app/authorization-policy.ts'
import { isTrustedDocument } from '../../app/policy.ts'
import type { ProfileController } from '../../app/profile-controller.ts'
import type { ProfileResources } from '../../app/profile-resources.ts'
import { createIpcRegistration } from '../../app/ipc/ipc-registration.ts'
import { managePluginGuarded } from '../../app/privileged-actions.ts'
import { normalizeSkillRoots } from '../skills/skill-paths.ts'
import { LocalOperationError, OperationCancelledError } from '../../storage/local-error.ts'

export const registerPluginIpc = (controller: ProfileController, window: BrowserWindow, url: string, trusted: TrustedConfirmation): (() => void) => {
  const pluginHost = controller.pluginHost
  const registration = createIpcRegistration(ipcMain, window, url, {
    fallback: '插件操作未确认，请刷新后重试。',
    // Plugin operations wrap backend failures into explicit public guidance before crossing IPC.
    message: (error) => {
      if (error instanceof Error && error.message) return error.message
      return typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' && error.message ? error.message : undefined
    },
  })
  const unsubscribe = pluginHost.subscribe((): void => {
    if (!window.isDestroyed()) window.webContents.send(pluginChannels.changed)
  })
  let unsubscribeManager: (() => void) | undefined
  const manager = controller.use((resources) => {
    unsubscribeManager = resources.plugins?.subscribe(() => {
      if (!window.isDestroyed()) window.webContents.send(pluginChannels.managerChanged)
    })
  })
  const check = (resources: ProfileResources, input: { scopeId: string; generation: string }): void => {
    if (resources.scope.scopeId !== input.scopeId || resources.scope.generation !== input.generation) throw new Error('Plugin scope expired')
  }
  const contents = window.webContents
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
      error instanceof Error ? error.message : typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' ? error.message : '插件操作未确认，请刷新后重试。'
    return new LocalOperationError(message, { cause: error })
  }
  const operations = new Map<string, Set<{ scopeId: string; generation: string; lifecycle: AbortController }>>()
  registration.method(pluginMethods.getPluginManager, (input) =>
    controller.use((resources) => {
      check(resources, input)
      if (!resources.plugins) throw new Error('Plugin manager unavailable')
      return resources.plugins.view()
    }),
  )
  registration.method(pluginMethods.managePlugin, async ({ operationId, scopeId, generation, ...request }) => {
    const scope = { scopeId, generation }
    const lifecycle = new AbortController()
    const entry = { scopeId, generation, lifecycle }
    const active = operations.get(operationId) ?? new Set<{ scopeId: string; generation: string; lifecycle: AbortController }>()
    active.add(entry)
    operations.set(operationId, active)
    const detachLifecycle = attachLifecycle(lifecycle)
    const guard = (): Promise<void> =>
      controller.readTransient(scope, () => {
        if (!available()) throw new Error('Management window closed')
        if (lifecycle.signal.aborted) throw new OperationCancelledError()
      })
    try {
      const plugins = await controller.use((resources) => {
        check(resources, scope)
        if (!resources.plugins) throw new Error('Plugin manager unavailable')
        return resources.plugins
      })
      if (lifecycle.signal.aborted) throw new OperationCancelledError()
      // Install identity is never taken from renderer-supplied pluginId or old record metadata.
      const record = request.action === 'install' ? undefined : request.pluginId ? plugins.view().plugins.find((row) => row.manifest.id === request.pluginId) : undefined
      if ((request.action === 'enable' || request.action === 'update' || request.action === 'approve-builds') && !record) throw new Error('Installed plugin required')
      let managedRequest = request
      let inspection: PluginInspection | undefined
      if (request.action === 'install' || request.action === 'update') {
        if (!request.source) throw new Error('Installation source required')
        inspection = await plugins.inspectSource(operationId, request.source, { signal: lifecycle.signal, guard })
        if (lifecycle.signal.aborted) throw new OperationCancelledError()
        if (!inspection.compatible) throw new Error(inspection.reason ?? 'Incompatible plugin')
        if (request.action === 'update' && (inspection.manifest.id !== record!.manifest.id || inspection.packageName !== record!.packageName))
          throw new Error('Update must retain plugin and package identities')
        managedRequest = { ...request, source: inspection.source }
        if (request.action === 'install') delete managedRequest.pluginId
      }
      const buildPlugin = record
        ? { pluginId: record.manifest.id, packageName: record.packageName, version: record.manifest.version, source: record.source }
        : inspection
          ? { pluginId: inspection.manifest.id, packageName: inspection.packageName, version: inspection.manifest.version, source: inspection.source }
          : undefined
      return await managePluginGuarded(
        plugins,
        trusted,
        operationId,
        managedRequest,
        record,
        {
          signal: lifecycle.signal,
          guard,
          approveBuilds: (builds, signal) => trusted.confirm(pluginBuildConfirmation(builds, buildPlugin), { signal }),
        },
        inspection,
      )
    } catch (error: unknown) {
      throw publicPluginError(error, lifecycle)
    } finally {
      detachLifecycle()
      active.delete(entry)
      if (!active.size) operations.delete(operationId)
    }
  })
  registration.method(pluginMethods.cancelPluginOperation, async (input) => {
    for (const entry of operations.get(input.operationId) ?? []) if (entry.scopeId === input.scopeId && entry.generation === input.generation) entry.lifecycle.abort()
    const plugins = await controller.use((resources) => {
      check(resources, input)
      return resources.plugins
    })
    await plugins?.cancel(input.operationId)
  })
  registration.method(pluginMethods.getPlugins, (input) =>
    controller.use((resources) => {
      check(resources, input)
      return pluginHost.catalog()
    }),
  )
  registration.method(pluginMethods.readPluginSlot, (input) =>
    controller.use((resources) => {
      check(resources, input)
      return pluginHost.read(resources, input.pluginId, input.slot, input.id)
    }),
  )
  registration.method(pluginMethods.writePluginSetting, async (input) => {
    const lifecycle = new AbortController()
    const detachLifecycle = attachLifecycle(lifecycle)
    const guard = (): void => {
      if (!available()) throw new Error('Management window closed')
      if (lifecycle.signal.aborted) throw new OperationCancelledError()
    }
    try {
      const previous = await controller.use((resources) => {
        check(resources, input)
        guard()
        return pluginHost.read(resources, input.pluginId, 'settings', input.id)
      })
      const baseline = canonicalJson(previous)
      const skillSetting = input.pluginId === 'general' && input.id === 'skills'
      const next = skillSetting ? normalizeSkillRoots(parseDto(SkillRootsSchema, input.value)) : input.value
      const change = builtinPluginSettingChange(input, previous, next)
      if (change) {
        if (!(await trusted.confirm(change, { signal: lifecycle.signal })) || lifecycle.signal.aborted) throw new OperationCancelledError()
      }
      return await controller.use(async (resources) => {
        check(resources, input)
        guard()
        if (canonicalJson(pluginHost.read(resources, input.pluginId, 'settings', input.id)) !== baseline) throw new LocalOperationError('插件设置已变化，请刷新后重新确认。')
        if (skillSetting && canonicalJson(normalizeSkillRoots(parseDto(SkillRootsSchema, input.value))) !== canonicalJson(next))
          throw new LocalOperationError('技能根目录真实路径已变化，请刷新后重新确认。')
        guard()
        return pluginHost.write(resources, input.pluginId, input.id, input.expectedRevision, next)
      })
    } catch (error: unknown) {
      throw publicPluginError(error, lifecycle)
    } finally {
      detachLifecycle()
    }
  })
  return (): void => {
    for (const active of operations.values()) for (const entry of active) entry.lifecycle.abort()
    operations.clear()
    unsubscribe()
    void manager.then(() => unsubscribeManager?.())
    registration.dispose()
  }
}
