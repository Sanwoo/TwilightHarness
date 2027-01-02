/**
 * Module: renderer/plugins/plugin-runtime-lifecycle
 * Responsibility: client plugin catalog synchronization, activation ordering and lifecycle cleanup.
 * Boundary: owns renderer-side plugin activation effects; provider rendering stays in plugin-runtime.
 */
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { BuiltinCatalog } from '@workspace/shared/capabilities'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { loadPluginClient } from './plugin-client-module.ts'
import { emptyClientState, type PluginClientState } from './plugin-client-state.ts'
import { desktopClient, getDesktopBridge } from '../app/clients/plugins.ts'
import { activateClient } from './plugin-runtime-store'
import { lazyContent } from '../app/lazy-content.tsx'

interface InstalledClient {
  key: string
  dispose: () => void
}

interface RefreshContext {
  key: string
  scopeId: string
  generation: string
  isActive: () => boolean
  installed: Map<string, InstalledClient>
  setState: Dispatch<SetStateAction<PluginClientState & { key: string }>>
}

/** Current plugin client state and a guarded refresh action for the provider context. */
export interface PluginClientLifecycle {
  state: PluginClientState
  refresh: () => void
}

const LazyDeclarativeSetting = lazyContent(async () => ({ default: (await import('./declarative-setting.tsx')).DeclarativeSetting }), '插件设置')

const removeStaleClients = (catalog: BuiltinCatalog, installed: Map<string, InstalledClient>): void => {
  installed.forEach((value, id) => {
    if (!catalog.some((module) => module.id === id && JSON.stringify(module) === value.key)) {
      installed.delete(id)
      value.dispose()
    }
  })
}

const activateNewClients = async (
  catalog: BuiltinCatalog,
  installed: Map<string, InstalledClient>,
  isActive: () => boolean,
  scope: LocalScopeInput,
  activationErrors: Record<string, string>,
): Promise<void> => {
  const loading = catalog
    .filter((module) => !installed.has(module.id))
    .map((module) => ({
      module,
      result: loadPluginClient(module).then(
        (client) => ({ client }),
        (error: unknown) => ({ error }),
      ),
    }))
  for (const { module, result } of loading) {
    const loaded = await result
    if (!isActive()) break
    try {
      if ('error' in loaded) throw loaded.error
      const dispose = activateClient(module, loaded.client, scope, (pluginId, id, settingScope, schema) => () => (
        <LazyDeclarativeSetting pluginId={pluginId} id={id} scope={settingScope} schema={schema} />
      ))
      if (!isActive()) dispose()
      else installed.set(module.id, { key: JSON.stringify(module), dispose })
    } catch (error: unknown) {
      activationErrors[module.id] = `插件 ${module.id} 客户端加载失败，请重试。`
      console.error(`Client plugin ${module.id} activation failed`, error)
    }
  }
}

const refreshClients = async ({ key, scopeId, generation, isActive, installed, setState }: RefreshContext): Promise<void> => {
  setState((saved) => ({ ...(saved.key === key ? saved : emptyClientState), key, loading: true }))
  try {
    const catalog = await desktopClient.getBuiltinCatalog({ scopeId, generation })
    if (!isActive()) return
    const activationErrors: Record<string, string> = {}
    removeStaleClients(catalog, installed)
    await activateNewClients(catalog, installed, isActive, { scopeId, generation }, activationErrors)
    if (isActive()) setState({ key, loading: false, catalogError: '', activationErrors })
  } catch (error: unknown) {
    if (!isActive()) return
    setState((saved) => ({ ...saved, key, loading: false, catalogError: '插件目录读取失败，请刷新后重试。' }))
    console.error('Client catalog unavailable', error)
  }
}

/** Synchronize loaded plugin clients with the current profile scope and expose a guarded refresh. */
export const usePluginClientLifecycle = (scopeId: string | undefined, generation: string | undefined): PluginClientLifecycle => {
  const key = JSON.stringify([scopeId, generation])
  const [state, setState] = useState<PluginClientState & { key: string }>({ ...emptyClientState, key: '' })
  const refreshAction = useRef<{ key: string; run: () => void } | null>(null)
  useEffect((): (() => void) | undefined => {
    if (!scopeId || !generation || !getDesktopBridge()) return
    let active = true
    let pending = Promise.resolve()
    const installed = new Map<string, InstalledClient>()
    const context: RefreshContext = { key, scopeId, generation, isActive: () => active, installed, setState }
    const refresh = (): void => {
      pending = pending.then(() => refreshClients(context))
    }
    refreshAction.current = { key, run: refresh }
    const unsubscribe = desktopClient.onBuiltinChanged(refresh)
    refresh()
    return (): void => {
      active = false
      refreshAction.current = null
      unsubscribe()
      installed.forEach((entry) => entry.dispose())
      installed.clear()
    }
  }, [scopeId, generation, key])
  const current = state.key === key ? state : { ...emptyClientState, loading: !!scopeId && !!generation }
  const refresh = (): void => {
    if (refreshAction.current?.key === key) refreshAction.current.run()
  }
  return { state: current, refresh }
}
