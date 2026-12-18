import { loadPluginClient, type ClientModule } from './plugin-client-module.ts'
import { createSessionDraft } from '../app/session-draft.ts'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { isCancelledToolError } from '../workbench/execution/task-presentation.ts'
import { PluginBoundary } from './plugin-boundary.tsx'
import { createElement, useEffect, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react'
import { emptyClientState, PluginClientContext, usePluginClientState, type PluginClientState } from './plugin-client-state.ts'
import type { PluginCatalog, LocalScopeInput, ToolResult, JsonValue } from '@workspace/shared'
import { createChangeNotifier } from '@workspace/shared/common'
import { useLocalView, refreshLocalView } from '../app/local-state.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { Button } from '@workspace/ui/components/button'
import { Textarea } from '@workspace/ui/components/textarea'

type Renderer = (value: unknown) => ReactElement
type SlotComponent = (props: { value: unknown }) => ReactElement
export interface ClientPluginContext {
  ui: { createElement: typeof createElement; useState: typeof useState; useEffect: typeof useEffect }
  registerSettings: (id: string, render: Renderer) => () => void
  registerResource: (id: string, render: Renderer) => () => void
  registerResult: (id: string, render: Renderer) => () => void
  bridge: {
    readSetting: (id: string) => Promise<unknown>
    writeSetting: (id: string, revision: number, value: JsonValue) => Promise<unknown>
    readResource: (id: string) => Promise<unknown>
  }
}
let entries = new Map<string, SlotComponent>()
const { notify, subscribe } = createChangeNotifier()
const snapshot = (): ReadonlyMap<string, SlotComponent> => entries
const activateClient = (module: PluginCatalog[number], client: ClientModule, scope: LocalScopeInput): (() => void) => {
  if (typeof client.activate !== 'function') throw new Error('Client plugin must export activate')
  const releases: (() => void)[] = []
  const register = (kind: string, id: string, render: Renderer): (() => void) => {
    const key = `${kind}:${module.id}:${id}`
    if (
      !active ||
      !/^[a-z][a-z0-9_-]{0,63}$/.test(id) ||
      entries.has(key) ||
      releases.length >= 24 ||
      (kind === 'settings' && !module.settings.includes(id)) ||
      (kind === 'resources' && !module.resources.includes(id))
    )
      throw new Error('Invalid client registration')
    const Component: SlotComponent = ({ value }) => render(value)
    entries = new Map(entries).set(key, Component)
    notify()
    const dispose = (): void => {
      if (entries.get(key) !== Component) return
      entries = new Map(entries)
      entries.delete(key)
      notify()
    }
    releases.push(dispose)
    return dispose
  }
  const check = (kind: 'settings' | 'resources', id: string): void => {
    if (!module[kind].includes(id)) throw new Error('Bridge slot is outside the plugin namespace')
  }
  let active = true
  let instance: ReturnType<typeof client.activate>
  try {
    instance = client.activate({
      ui: { createElement, useState, useEffect },
      registerSettings: (id, render) => register('settings', id, render),
      registerResource: (id, render) => register('resources', id, render),
      registerResult: (id, render) => register('results', id, render),
      bridge: {
        readSetting: (id) => {
          if (!active) throw new Error('Client module disposed')
          check('settings', id)
          return window.harness!.readPluginSlot({ ...scope, pluginId: module.id, slot: 'settings', id })
        },
        writeSetting: (id, expectedRevision, value) => {
          if (!active) throw new Error('Client module disposed')
          check('settings', id)
          return window.harness!.writePluginSetting({ ...scope, pluginId: module.id, id, expectedRevision, value }).then(async (saved) => {
            await refreshLocalView()
            return saved
          })
        },
        readResource: (id) => {
          if (!active) throw new Error('Client module disposed')
          check('resources', id)
          return window.harness!.readPluginSlot({ ...scope, pluginId: module.id, slot: 'resources', id })
        },
      },
    })
    if (!instance || typeof instance.dispose !== 'function') throw new Error('Client activate must return dispose')
    module.settingSchemas?.forEach(({ id }) => {
      if (!entries.has(`settings:${module.id}:${id}`)) register('settings', id, () => <DeclarativeSetting pluginId={module.id} id={id} scope={scope} />)
    })
  } catch (error: unknown) {
    active = false
    releases.reverse().forEach((release) => release())
    throw error
  }
  return (): void => {
    if (!active) return
    active = false
    try {
      instance.dispose()
    } finally {
      releases.reverse().forEach((release) => release())
    }
  }
}

/** Modules and published status belong to the current profile; refreshes retain unchanged registrations. */
export const PluginProvider = ({ children }: { children: ReactNode }): ReactElement => {
  const scopeId = useLocalView((state) => state.snapshot?.scopeId)
  const generation = useLocalView((state) => state.snapshot?.generation)
  const key = JSON.stringify([scopeId, generation])
  const [state, setState] = useState<PluginClientState & { key: string }>({ ...emptyClientState, key: '' })
  const refreshAction = useRef<{ key: string; run: () => void } | null>(null)
  useEffect((): (() => void) | undefined => {
    if (!scopeId || !generation || !window.harness) return
    let active = true
    let pending = Promise.resolve()
    const installed = new Map<string, { key: string; dispose: () => void }>()
    const refresh = (): void => {
      pending = pending
        .then(async () => {
          if (!active) return
          setState((saved) => ({ ...(saved.key === key ? saved : emptyClientState), key, loading: true }))
          const catalog = await window.harness!.getPlugins({ scopeId, generation })
          if (!active) return
          const activationErrors: Record<string, string> = {}
          installed.forEach((value, id) => {
            if (!catalog.some((module) => module.id === id && JSON.stringify(module) === value.key)) {
              installed.delete(id)
              value.dispose()
            }
          })
          // Start independent imports together, but preserve catalog activation/disposal ordering.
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
            if (!active) break
            try {
              if ('error' in loaded) throw loaded.error
              const dispose = activateClient(module, loaded.client, { scopeId, generation })
              if (!active) dispose()
              else installed.set(module.id, { key: JSON.stringify(module), dispose })
            } catch (error: unknown) {
              activationErrors[module.id] = `插件 ${module.id} 客户端加载失败，请重试。`
              console.error(`Client plugin ${module.id} activation failed`, error)
            }
          }
          if (active) setState({ key, loading: false, catalogError: '', activationErrors })
        })
        .catch((error: unknown) => {
          if (!active) return
          setState((saved) => ({ ...saved, key, loading: false, catalogError: '插件目录读取失败，请重试。' }))
          console.error('Client catalog unavailable', error)
        })
    }
    refreshAction.current = { key, run: refresh }
    const unsubscribe = window.harness.onPluginsChanged(refresh)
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
  return (
    <PluginClientContext
      value={{
        ...current,
        refresh: (): void => {
          if (refreshAction.current?.key === key) refreshAction.current.run()
        },
      }}
    >
      {children}
    </PluginClientContext>
  )
}

export const PluginCatalogStatus = (): ReactElement => {
  const { loading, catalogError, refresh } = usePluginClientState()
  return (
    <>
      {loading ? (
        <p role="status" className="text-muted-foreground text-sm">
          正在读取插件客户端…
        </p>
      ) : null}
      {catalogError ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-destructive text-sm">
            {catalogError}
          </p>
          <Button variant="outline" disabled={loading} onClick={refresh}>
            重试插件目录
          </Button>
        </div>
      ) : null}
    </>
  )
}

export const PluginActivationError = ({ pluginId }: { pluginId: string }): ReactElement | null => {
  const { loading, activationErrors, refresh } = usePluginClientState()
  return activationErrors[pluginId] ? (
    <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-destructive text-sm">
        {activationErrors[pluginId]}
      </p>
      <Button variant="outline" disabled={loading} onClick={refresh}>
        重试插件 {pluginId}
      </Button>
    </div>
  ) : null
}

const PluginSlot = ({ renderer, value, fallback }: { renderer: SlotComponent; value: unknown; fallback?: ReactNode }): ReactElement => {
  const scopeId = useLocalView((state) => state.snapshot?.scopeId)
  const generation = useLocalView((state) => state.snapshot?.generation)
  return <PluginBoundary key={`${scopeId}/${generation}`} renderer={renderer} value={value} fallback={fallback} />
}

export const PluginSettings = ({ pluginId }: { pluginId?: string }): ReactElement => {
  const slots = useSyncExternalStore(subscribe, snapshot)
  const { activationErrors } = usePluginClientState()
  return (
    <>
      {(pluginId ? [pluginId] : Object.keys(activationErrors)).map((id) => (
        <PluginActivationError key={id} pluginId={id} />
      ))}
      {[...slots]
        .filter(([key]) => key.startsWith(pluginId ? `settings:${pluginId}:` : 'settings:'))
        .map(([key, Render]) => (
          <PluginSlot key={key} renderer={Render} value={null} />
        ))}
    </>
  )
}
export const PluginResource = ({ pluginId, id, value }: { pluginId: string; id: string; value: unknown }): ReactElement => {
  const slots = useSyncExternalStore(subscribe, snapshot)
  const Render = slots.get(`resources:${pluginId}:${id}`)
  return Render ? <PluginSlot renderer={Render} value={value} /> : <p role="status">资源模块不可用。</p>
}
export const ToolResultCard = ({ result }: { result: ToolResult }): ReactElement => {
  const slots = useSyncExternalStore(subscribe, snapshot)
  const Render = result.meta ? slots.get(`results:${result.meta.renderer}`) : undefined
  const raw = <RawToolResult result={result} />
  if (result.error)
    return (
      <div className="flex flex-col gap-2">
        <p role={isCancelledToolError(result.error.code) ? 'status' : 'alert'}>
          {result.error.code} · {result.error.message}
        </p>
        {Render && result.meta && ['general:web', 'general:ptc'].includes(result.meta.renderer) ? <PluginSlot renderer={Render} value={result.meta.data} fallback={raw} /> : null}
      </div>
    )
  return Render && result.meta ? <PluginSlot renderer={Render} value={result.meta.data} fallback={raw} /> : raw
}

const RawToolResult = ({ result }: { result: ToolResult }): ReactElement => <pre className="text-sm break-words whitespace-pre-wrap">{JSON.stringify(result.value ?? result.content, null, 2)}</pre>

const declarativeDrafts = createSessionDraft<{ text: string; revision: number | null }>()

const DeclarativeSetting = ({ pluginId, id, scope }: { pluginId: string; id: string; scope: LocalScopeInput }): ReactElement => {
  const [saved, setSaved] = useState({ text: '', revision: null as number | null })
  const editor = declarativeDrafts.useDraft(scope, JSON.stringify([pluginId, id]), saved)
  const { text: draft, revision } = editor.value
  const setDraft = (text: string): void => editor.change({ text })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [attempt, setAttempt] = useState(0)
  const request = JSON.stringify([scope.scopeId, scope.generation, pluginId, id, attempt])
  const [reading, setReading] = useState({ key: '', error: '' })
  const loading = reading.key !== request
  const conflict = editor.edited && saved.revision !== null && revision !== saved.revision
  const accept = (value: unknown): void => {
    if (!value || typeof value !== 'object' || !('revision' in value) || typeof value.revision !== 'number' || !('value' in value)) throw new Error('设置需返回 revision 和 value')
    setSaved({ text: JSON.stringify(value.value, null, 2), revision: value.revision })
  }
  useEffect(() => {
    let active = true
    void window
      .harness!.readPluginSlot({ ...scope, pluginId, slot: 'settings', id })
      .then((value) => {
        if (active) {
          accept(value)
          setReading({ key: request, error: '' })
        }
      })
      .catch((error: unknown) => {
        if (active) setReading({ key: request, error: String(error) })
      })
    return () => {
      active = false
    }
  }, [scope, pluginId, id, request])
  const save = async (): Promise<void> => {
    if (revision === null) return
    setBusy(true)
    setMessage('')
    try {
      accept(await window.harness!.writePluginSetting({ ...scope, pluginId, id, expectedRevision: revision, value: JSON.parse(draft) as JsonValue }))
      editor.reset(editor.value)
      setMessage('已保存')
    } catch (error: unknown) {
      setMessage(ipcErrorMessage(error, '设置保存失败'))
      setAttempt((value) => value + 1)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col items-start gap-2">
      {conflict ? <DraftConflict disabled={busy || loading} reload={(): void => editor.reset()} rebase={(): void => editor.change({ revision: saved.revision })} /> : null}
      <label className="w-full text-sm">
        {id}
        <Textarea className="mt-2 font-mono" aria-label={`${pluginId} ${id}`} value={draft} onChange={(event) => setDraft(event.target.value)} disabled={revision === null || busy} />
      </label>
      <Button
        variant="outline"
        disabled={revision === null || busy || loading || conflict}
        onClick={() => {
          void save()
        }}
      >
        保存 {id}
      </Button>
      <Button variant="ghost" disabled={busy || loading} onClick={(): void => setAttempt((value) => value + 1)}>
        重新读取 {id}
      </Button>
      {!loading && reading.error ? <p role="alert">{reading.error}</p> : null}
      {message ? (
        <p role="status" className="text-sm">
          {message}
        </p>
      ) : null}
    </div>
  )
}
