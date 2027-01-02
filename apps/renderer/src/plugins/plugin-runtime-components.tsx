/**
 * Module: renderer/plugins/plugin-runtime-components
 * Responsibility: plugin slot renderers, catalog status and declarative settings editor.
 * Boundary: renders slots through boundary isolation; main owns plugin authority.
 */
import { PluginBoundary } from './plugin-boundary.tsx'
import { useSyncExternalStore, type ReactElement, type ReactNode } from 'react'
import { usePluginClientState } from './plugin-client-state.ts'
import type { ToolResult } from '@workspace/shared/capabilities'
import { useLocalView } from '../app/local-state.ts'
import { Button } from '@workspace/ui/components/button'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { snapshot, subscribe, type SlotComponent } from './plugin-runtime-store'

/** Plugin slot renderers, slot wrappers and the declarative settings editor. */
export const PluginCatalogStatus = (): ReactElement => {
  const { loading, catalogError, refresh } = usePluginClientState()
  return (
    <>
      {loading ? <Skeleton className="h-9 w-full max-w-sm rounded-lg" role="status" aria-busy="true" aria-label="正在读取插件客户端…" /> : null}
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

/** Activation failure notice and retry action for one plugin client. */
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

/** Render activation errors and declared settings slots for one plugin, or one named setting slot. */
export const PluginSettings = ({ pluginId, settingId }: { pluginId?: string; settingId?: string }): ReactElement => {
  const slots = useSyncExternalStore(subscribe, snapshot)
  const { activationErrors } = usePluginClientState()
  const matches = ([key]: readonly [string, unknown]): boolean =>
    settingId ? Boolean(pluginId) && key === `settings:${pluginId}:${settingId}` : key.startsWith(pluginId ? `settings:${pluginId}:` : 'settings:')
  return (
    <>
      {settingId ? null : (pluginId ? [pluginId] : Object.keys(activationErrors)).map((id) => <PluginActivationError key={id} pluginId={id} />)}
      {[...slots].filter(matches).map(([key, Render]) => (
        <PluginSlot key={key} renderer={Render} value={null} />
      ))}
    </>
  )
}

/** Render a registered plugin resource slot or its unavailable notice. */
export const PluginResource = ({ pluginId, id, value }: { pluginId: string; id: string; value: unknown }): ReactElement => {
  const slots = useSyncExternalStore(subscribe, snapshot)
  const Render = slots.get(`resources:${pluginId}:${id}`)
  return Render ? <PluginSlot renderer={Render} value={value} /> : <p role="status">此资源的插件界面模块不可用，请刷新插件或更新后重试。</p>
}

const isCancelledToolError = (code: string | undefined): boolean => code === 'WEB_ABORTED' || code === 'ABORTED' || code === 'ABORTED_BEFORE_DISPATCH'

const RawToolResult = ({ result }: { result: ToolResult }): ReactElement => <pre className="text-sm break-words whitespace-pre-wrap">{JSON.stringify(result.value ?? result.content, null, 2)}</pre>

/** Tool result card with plugin renderer fallback and raw JSON output. */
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
