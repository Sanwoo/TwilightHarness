import { isCancelledToolError } from '../execution/task-presentation.ts'
import { PluginBoundary } from './plugin-boundary.tsx'
import { createElement, useEffect, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react'
import type { PluginCatalog, LocalScopeInput, ToolResult, JsonValue } from '@workspace/contracts'
import { useLocalView, refreshLocalView } from '../app/local-state.ts'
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
const listeners = new Set<() => void>()
const notify = (): void => {
  listeners.forEach((listener) => listener())
}
const snapshot = (): ReadonlyMap<string, SlotComponent> => entries
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return (): void => {
    listeners.delete(listener)
  }
}
// External URLs are issued only by the active Host catalog and served by its revocable local protocol.
const clients = { 'general/client.js': () => import('./builtin-plugin-client.tsx') }

const activateClient = async (module: PluginCatalog[number], scope: LocalScopeInput): Promise<() => void> => {
  const entry = module.clientEntry
  if (entry && entry !== 'general/client.js' && !entry.startsWith(`twilight-plugin://${module.id}/`)) throw new Error('Client resource is not installed')
  const client: { activate: (context: ClientPluginContext) => { dispose: () => void } } = !entry
    ? { activate: () => ({ dispose: () => {} }) }
    : entry === 'general/client.js'
      ? await clients[entry]()
      : await import(/* @vite-ignore */ entry)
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

/** Modules are scoped to the current profile; unmount releases registrations and bridge access. */
export const PluginProvider = ({ children }: { children: ReactNode }): ReactElement => {
  const scopeId = useLocalView((state) => state.snapshot?.scopeId)
  const generation = useLocalView((state) => state.snapshot?.generation)
  useEffect((): (() => void) | undefined => {
    if (!scopeId || !generation || !window.harness) return
    let active = true
    let pending = Promise.resolve()
    const installed = new Map<string, { key: string; dispose: () => void }>()
    const refresh = (): void => {
      pending = pending
        .then(async () => {
          const catalog = await window.harness!.getPlugins({ scopeId, generation })
          if (!active) return
          installed.forEach((value, id) => {
            if (!catalog.some((module) => module.id === id && JSON.stringify(module) === value.key)) {
              installed.delete(id)
              value.dispose()
            }
          })
          for (const module of catalog) {
            if (!active || installed.has(module.id)) continue
            try {
              const dispose = await activateClient(module, { scopeId, generation })
              if (!active) dispose()
              else installed.set(module.id, { key: JSON.stringify(module), dispose })
            } catch (error: unknown) {
              console.error(`Client plugin ${module.id} activation failed`, error)
            }
          }
        })
        .catch((error: unknown) => {
          console.error('Client catalog unavailable', error)
        })
    }
    const unsubscribe = window.harness.onPluginsChanged(refresh)
    refresh()
    return (): void => {
      active = false
      unsubscribe()
      installed.forEach((entry) => entry.dispose())
      installed.clear()
    }
  }, [scopeId, generation])
  return <>{children}</>
}

const PluginSlot = ({ renderer, value, fallback }: { renderer: SlotComponent; value: unknown; fallback?: ReactNode }): ReactElement => {
  const scopeId = useLocalView((state) => state.snapshot?.scopeId)
  const generation = useLocalView((state) => state.snapshot?.generation)
  return <PluginBoundary key={`${scopeId}/${generation}`} renderer={renderer} value={value} fallback={fallback} />
}

export const PluginSettings = ({ pluginId }: { pluginId?: string }): ReactElement => {
  const slots = useSyncExternalStore(subscribe, snapshot)
  return (
    <>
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
  const raw = <pre className="text-sm break-words whitespace-pre-wrap">{JSON.stringify(result.value ?? result.content, null, 2)}</pre>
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

const DeclarativeSetting = ({ pluginId, id, scope }: { pluginId: string; id: string; scope: LocalScopeInput }): ReactElement => {
  const [draft, setDraft] = useState('')
  const [revision, setRevision] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const accept = (value: unknown): void => {
    if (!value || typeof value !== 'object' || !('revision' in value) || typeof value.revision !== 'number' || !('value' in value)) throw new Error('设置需返回 revision 和 value')
    setDraft(JSON.stringify(value.value, null, 2))
    setRevision(value.revision)
  }
  useEffect(() => {
    let active = true
    void window
      .harness!.readPluginSlot({ ...scope, pluginId, slot: 'settings', id })
      .then((value) => {
        if (active) accept(value)
      })
      .catch((error: unknown) => {
        if (active) setMessage(String(error))
      })
    return () => {
      active = false
    }
  }, [scope, pluginId, id])
  const save = async (): Promise<void> => {
    if (revision === null) return
    setBusy(true)
    setMessage('')
    try {
      accept(await window.harness!.writePluginSetting({ ...scope, pluginId, id, expectedRevision: revision, value: JSON.parse(draft) as JsonValue }))
      setMessage('已保存')
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : '设置保存失败')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col items-start gap-2">
      <label className="w-full text-sm">
        {id}
        <Textarea className="mt-2 font-mono" aria-label={`${pluginId} ${id}`} value={draft} onChange={(event) => setDraft(event.target.value)} disabled={revision === null || busy} />
      </label>
      <Button
        variant="outline"
        disabled={revision === null || busy}
        onClick={() => {
          void save()
        }}
      >
        保存 {id}
      </Button>
      {message ? (
        <p role="status" className="text-sm">
          {message}
        </p>
      ) : null}
    </div>
  )
}
