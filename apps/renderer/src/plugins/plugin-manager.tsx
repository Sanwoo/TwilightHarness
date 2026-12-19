/** Local settings panel for installing, inspecting and managing external plugins. */

import type { ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { PluginCatalogStatus } from './plugin-runtime.tsx'
import { usePluginManagerController } from './plugin-manager-state.ts'
import { PluginActivationErrors, PluginCatalogList, PluginInspectionStatus, PluginOperationLogs, PluginOperationStatus, PluginSourceControls } from './plugin-manager-parts.tsx'

/** Coordinate plugin source drafts, catalog refresh and operation feedback. */
export const PluginManagerPanel = (): ReactElement => {
  const { snapshot, catalog, actions, logsOpen, setLogsOpen } = usePluginManagerController()
  const { clients, view, readError, refreshCatalog } = catalog
  const { source, setSource, inspection, setInspection, error, activeOperation, disabled, run, update, cancel, retry } = actions
  return (
    <section aria-label="插件管理" className="settings-section">
      <div>
        <h2 className="text-lg font-medium">插件</h2>
        <p className="text-muted-foreground mt-2 text-sm">插件以应用宿主权限执行，不受工作区沙箱隔离。仅安装你信任的代码。</p>
      </div>
      <PluginSourceControls
        source={source}
        disabled={disabled}
        inspection={inspection}
        onSourceChange={(value): void => {
          setSource(value)
          setInspection(null)
        }}
        onAction={run}
      />
      {inspection ? <PluginInspectionStatus inspection={inspection} /> : null}
      {activeOperation ? <PluginOperationStatus operationId={activeOperation} onCancel={cancel} /> : null}
      <Button variant="outline" disabled={disabled || !snapshot || clients.loading} onClick={refreshCatalog}>
        刷新插件
      </Button>
      <PluginCatalogStatus />
      <PluginActivationErrors activationErrors={clients.activationErrors} view={view} />
      {error || readError ? (
        <p role="alert" className="text-destructive text-sm break-words">
          {error || readError}
        </p>
      ) : null}
      <PluginCatalogList view={view} disabled={disabled} onAction={run} onUpdate={update} />
      <PluginOperationLogs view={view} logsOpen={logsOpen} setLogsOpen={setLogsOpen} disabled={disabled} onRetry={retry} />
    </section>
  )
}
