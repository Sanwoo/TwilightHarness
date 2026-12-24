/** Detail view for one installed plugin record with lifecycle actions, settings, resources and removal. */

import type { PluginAction, PluginManagerView, PluginRecord, PluginReceipt } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import type { ReactElement } from 'react'
import { PluginActivationError, PluginSettings } from './plugin-runtime.tsx'
import { PluginOperationLogs, PluginPendingBuilds, PluginRecordActions } from './plugin-manager-parts.tsx'
import { pluginReceiptBelongsTo, pluginStatusLabel } from './plugin-manager-state.ts'
import { ResourcePreview } from './plugin-resource-preview.tsx'
import { SettingsDetails } from '../settings/settings-details.tsx'
import { SettingsStatusLine } from '../settings/settings-feedback.tsx'
import { SettingsDetailBreadcrumb } from '../settings/settings-detail-breadcrumb.tsx'

interface PluginDetailProps {
  record: PluginRecord
  view: PluginManagerView
  active: PluginManagerView['active'][number] | undefined
  restartRequired: boolean
  disabled: boolean
  logsOpen: boolean
  setLogsOpen: (open: boolean) => void
  onAction: (request: PluginAction) => Promise<void>
  onUpdate: (record: PluginRecord) => void
  onRetry: (receipt: PluginReceipt) => void
  onBack: () => void
  onRemoved: () => void
}

const PluginDetailActions = ({ record, onAction, onUpdate, disabled }: Pick<PluginDetailProps, 'record' | 'disabled' | 'onAction' | 'onUpdate'>): ReactElement => (
  <section aria-label="插件管理" className="settings-section">
    <div className="settings-section-head">
      <h3 className="settings-section-title">插件管理</h3>
      <PluginRecordActions record={record} disabled={disabled} onAction={onAction} onUpdate={onUpdate} />
    </div>
  </section>
)

const PluginDetailSettings = ({ record, active }: Pick<PluginDetailProps, 'record' | 'active'>): ReactElement | null => {
  if (active?.settings.length) {
    return (
      <section aria-label="插件设置" className="settings-section">
        <h3 className="settings-section-title">设置</h3>
        <div className="settings-fields">
          <PluginSettings pluginId={record.manifest.id} />
        </div>
      </section>
    )
  }
  if (!active && record.manifest.settings.length) {
    return (
      <>
        <PluginActivationError pluginId={record.manifest.id} />
        <section aria-label="插件设置" className="settings-section">
          <h3 className="settings-section-title">设置</h3>
          <p className="settings-status-line">插件未运行，无法加载设置。</p>
        </section>
      </>
    )
  }
  return <PluginActivationError pluginId={record.manifest.id} />
}

const PluginDetailResources = ({ record, active }: Pick<PluginDetailProps, 'record' | 'active'>): ReactElement | null =>
  active?.resources.length ? (
    <SettingsDetails summary={`插件资源（${active.resources.length}）`}>
      {active.resources.map((id) => (
        <ResourcePreview key={id} pluginId={record.manifest.id} id={id} />
      ))}
    </SettingsDetails>
  ) : null

const PluginDetailHeading = ({ record, subtitle, onBack }: { record: PluginRecord; subtitle: string; onBack: () => void }): ReactElement => (
  <>
    <SettingsDetailBreadcrumb items={[{ label: '本机设置' }, { label: '插件', onClick: onBack }, { label: record.manifest.id }]} />
    <header className="settings-view-head">
      <h2 className="settings-page-title">{record.manifest.id}</h2>
      <p className="settings-page-subtitle">{subtitle}</p>
    </header>
    {record.reason ? <SettingsStatusLine error>{record.reason}</SettingsStatusLine> : null}
  </>
)

const PluginDetailLogs = ({
  view,
  pluginId,
  source,
  logsOpen,
  setLogsOpen,
  disabled,
  onRetry,
}: Pick<PluginDetailProps, 'view' | 'logsOpen' | 'setLogsOpen' | 'disabled' | 'onRetry'> & { pluginId: string; source: string }): ReactElement => (
  <PluginOperationLogs
    operations={view.operations.filter((receipt) => pluginReceiptBelongsTo(receipt, pluginId))}
    source={source}
    logsOpen={logsOpen}
    setLogsOpen={setLogsOpen}
    disabled={disabled}
    onRetry={onRetry}
  />
)

/** Detail composition for one plugin record. */
export const PluginManagerDetail = ({ record, view, active, restartRequired, disabled, logsOpen, setLogsOpen, onAction, onUpdate, onRetry, onBack, onRemoved }: PluginDetailProps): ReactElement => (
  <div className="settings-column">
    <section aria-label={`插件 ${record.manifest.id}`} className="settings-view">
      <PluginDetailHeading record={record} subtitle={`${record.manifest.version} · ${pluginStatusLabel(record, active, restartRequired)}`} onBack={onBack} />
      <PluginDetailActions record={record} disabled={disabled} onAction={onAction} onUpdate={onUpdate} />
      <PluginDetailSettings record={record} active={active} />
      <PluginDetailResources record={record} active={active} />
      <PluginPendingBuilds record={record} disabled={disabled} onAction={onAction} />
      <PluginDetailLogs view={view} pluginId={record.manifest.id} source={record.source} logsOpen={logsOpen} setLogsOpen={setLogsOpen} disabled={disabled} onRetry={onRetry} />
      <div className="settings-danger-zone">
        <Button
          type="button"
          variant="ghost"
          className="settings-danger-link"
          disabled={disabled}
          onClick={(): void => {
            void onAction({ action: 'remove', pluginId: record.manifest.id })
            onRemoved()
          }}
        >
          移除插件…
        </Button>
      </div>
    </section>
  </div>
)
