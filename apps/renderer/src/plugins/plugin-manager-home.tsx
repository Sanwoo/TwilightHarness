/** Plugin manager home view: install source, installed inventory and built-in capability settings. */

import type { LocalSnapshot } from '@workspace/shared/shell'
import type { PluginRecord } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import type { ReactElement } from 'react'
import { PluginActivationError, PluginCatalogStatus, PluginSettings } from './plugin-runtime.tsx'
import { PluginActivationErrors, PluginCatalogList, PluginInstallSection, PluginOperationLogs, PluginOperationStatus } from './plugin-manager-parts.tsx'
import { pluginReceiptBelongsTo, type usePluginManagerActions, type usePluginManagerCatalog } from './plugin-manager-state.ts'

type PluginCatalogController = ReturnType<typeof usePluginManagerCatalog>
type PluginActionController = ReturnType<typeof usePluginManagerActions>

const PluginBuiltinSection = (): ReactElement => (
  <section aria-label="内置能力" className="settings-section">
    <h3 className="settings-section-title">内置能力</h3>
    <PluginActivationError pluginId="general" />
    <div className="settings-builtin">
      <div>
        <PluginSettings pluginId="general" settingId="browser" />
      </div>
      <div>
        <PluginSettings pluginId="general" settingId="skills" />
      </div>
      <div>
        <PluginSettings pluginId="general" settingId="parallel" />
      </div>
    </div>
  </section>
)

const PluginInstalledSection = ({
  view,
  disabled,
  showRefresh,
  onRefresh,
  onOpen,
}: {
  view: PluginCatalogController['view']
  disabled: boolean
  showRefresh: boolean
  onRefresh: () => void
  onOpen: (record: PluginRecord) => void
}): ReactElement => (
  <section aria-label="已安装插件" className="settings-section">
    <div className="settings-section-head">
      <h3 className="settings-section-title">已安装插件</h3>
      {showRefresh ? (
        <Button type="button" variant="ghost" size="sm" className="settings-text-action" disabled={disabled} onClick={onRefresh}>
          刷新插件
        </Button>
      ) : null}
    </div>
    <PluginCatalogList view={view} onOpen={onOpen} />
  </section>
)

/** Install sources, installed plugin rows, built-in settings and operation logs. */
export const PluginManagerHome = ({
  snapshot,
  catalog,
  actions,
  logsOpen,
  setLogsOpen,
  onOpen,
}: {
  snapshot: LocalSnapshot | null
  catalog: PluginCatalogController
  actions: PluginActionController
  logsOpen: boolean
  setLogsOpen: (open: boolean) => void
  onOpen: (record: PluginRecord) => void
}): ReactElement => {
  const { clients, view, readError, refreshCatalog } = catalog
  const { source, setSource, inspection, setInspection, error, activeOperation, disabled, run, cancel, retry } = actions
  const showRefresh = Boolean(readError || error || clients.catalogError || clients.loading)
  const orphanOperations = view ? view.operations.filter((receipt) => !view.plugins.some((record) => pluginReceiptBelongsTo(receipt, record.manifest.id))) : []
  return (
    <div className="settings-column">
      <section aria-label="插件管理" className="settings-view">
        <header className="settings-view-head is-top">
          <h2 className="settings-page-title">插件</h2>
          <p className="settings-page-subtitle">插件以应用宿主权限执行，不受工作区沙箱隔离。仅安装你信任的代码。</p>
        </header>
        {activeOperation ? (
          <div className="settings-notice">
            <PluginOperationStatus operationId={activeOperation} onCancel={cancel} />
          </div>
        ) : null}
        <PluginInstallSection
          source={source}
          disabled={disabled}
          inspection={inspection}
          onSourceChange={(value): void => {
            setSource(value)
            setInspection(null)
          }}
          onAction={run}
        />
        <PluginCatalogStatus />
        <PluginActivationErrors activationErrors={clients.activationErrors} view={view} />
        {error || readError ? (
          <p role="alert" className="settings-status-line is-error">
            {error || readError}
          </p>
        ) : null}
        <PluginInstalledSection view={view} disabled={disabled || !snapshot || clients.loading} showRefresh={showRefresh} onRefresh={refreshCatalog} onOpen={onOpen} />
        <PluginBuiltinSection />
        {orphanOperations.length ? <PluginOperationLogs operations={orphanOperations} logsOpen={logsOpen} setLogsOpen={setLogsOpen} disabled={disabled} onRetry={retry} /> : null}
      </section>
    </div>
  )
}
