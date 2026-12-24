/** Detail view for one installed plugin record with lifecycle actions, settings, resources and removal. */

import type { PluginAction, PluginManagerView, PluginRecord, PluginReceipt } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { ChevronLeft } from 'lucide-react'
import type { ReactElement } from 'react'
import { PluginSettings } from './plugin-runtime.tsx'
import { PluginOperationLogs, PluginPendingBuilds, PluginRecordActions } from './plugin-manager-parts.tsx'
import { pluginReceiptBelongsTo, pluginStatusLabel } from './plugin-manager-state.ts'
import { ResourcePreview } from './plugin-resource-preview.tsx'
import { SettingsStatusLine } from '../settings/settings-feedback.tsx'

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

const PluginDetailStatus = ({ record, onAction, onUpdate, disabled }: Pick<PluginDetailProps, 'record' | 'disabled' | 'onAction' | 'onUpdate'>): ReactElement => (
  <section aria-label="插件状态" className="settings-section">
    <div className="settings-section-head">
      <h3 className="settings-section-title">状态</h3>
      <PluginRecordActions record={record} disabled={disabled} onAction={onAction} onUpdate={onUpdate} />
    </div>
    <div className="settings-kv-list">
      <div className="settings-kv-row">
        <span className="settings-kv-key">运行状态</span>
        <span className="settings-kv-value">
          {record.enabled ? '已启用' : '已停用'} · {record.manifest.version}
        </span>
      </div>
    </div>
  </section>
)

const PluginDetailSettings = ({ record, active }: Pick<PluginDetailProps, 'record' | 'active'>): ReactElement => (
  <section aria-label="插件设置" className="settings-section">
    <h3 className="settings-section-title">设置</h3>
    {active ? (
      <div className="settings-fields">
        <PluginSettings pluginId={record.manifest.id} />
      </div>
    ) : (
      <p className="settings-status-line">插件未运行，无法加载设置。</p>
    )}
  </section>
)

const PluginDetailResources = ({ record, active }: Pick<PluginDetailProps, 'record' | 'active'>): ReactElement | null =>
  active?.resources.length ? (
    <section aria-label="插件资源" className="settings-section">
      <h3 className="settings-section-title">资源</h3>
      <div className="settings-fields">
        {active.resources.map((id) => (
          <ResourcePreview key={id} pluginId={record.manifest.id} id={id} />
        ))}
      </div>
    </section>
  ) : null

const PluginDetailHeading = ({ record, subtitle, onBack }: { record: PluginRecord; subtitle: string; onBack: () => void }): ReactElement => (
  <>
    <button type="button" className="settings-back" onClick={onBack}>
      <ChevronLeft aria-hidden="true" />
      <span>插件</span>
    </button>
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
      <PluginDetailStatus record={record} disabled={disabled} onAction={onAction} onUpdate={onUpdate} />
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
