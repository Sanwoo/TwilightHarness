/**
 * Module: renderer/plugins/plugin-manager-detail
 * Responsibility: installed plugin detail view with lifecycle controls, settings, resources, logs and removal.
 * Boundary: view composition only; plugin authority, persistence and native confirmation remain in main and controller actions.
 */
import type { ReactElement } from 'react'
import { Plug, Trash2, TriangleAlert } from 'lucide-react'
import type { PluginAction, PluginManagerView, PluginReceipt, PluginRecord } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Switch } from '@workspace/ui/components/switch'
import { PluginActivationError, PluginSettings } from './plugin-runtime.tsx'
import { usePluginSettingsAvailable } from './plugin-runtime-slots.ts'
import { PluginBackLink, PluginNotice, PluginSectionHeading } from './plugin-manager-parts.tsx'
import { PluginReceiptList } from './plugin-manager-receipts.tsx'
import { pluginLatestOperations } from './plugin-manager-model.ts'
import { pluginReceiptBelongsTo, pluginStatusLabel, pluginStatusTone } from './plugin-manager-state.ts'
import { ResourcePreview } from './plugin-resource-preview.tsx'
import { SettingsDetails } from '../settings/settings-details.tsx'

interface PluginDetailProps {
  record: PluginRecord
  view: PluginManagerView
  active: PluginManagerView['active'][number] | undefined
  restartRequired: boolean
  disabled: boolean
  onAction: (request: PluginAction) => Promise<PluginReceipt | null>
  onUpdate: (record: PluginRecord) => void
  onRetry: (receipt: PluginReceipt) => void
  onBack: () => void
  onRemoved: () => void
}

const shortBuild = (build: string): string => {
  const at = build.indexOf('@', build.startsWith('@') ? 1 : 0)
  return at > 0 ? build.slice(0, at) : build
}

const DetailHeading = ({ record, active, restartRequired, disabled, onAction, onUpdate, onBack }: Omit<PluginDetailProps, 'view' | 'onRetry' | 'onRemoved'>): ReactElement => {
  const switchId = `plugin-enabled-${record.manifest.id}`
  const status = pluginStatusLabel(record, active, restartRequired)
  const tone = pluginStatusTone(record, active, restartRequired)
  return (
    <>
      <PluginBackLink onBack={onBack} />
      <header className="plugin-detail-head">
        <span className="plugin-avatar">
          <Plug aria-hidden="true" />
        </span>
        <div className="plugin-detail-title">
          <div className="plugin-title-row">
            <h1 className="plugin-detail-name" data-plugin-heading tabIndex={-1}>
              {record.manifest.id}
            </h1>
            <span className="plugin-chip">v{record.manifest.version}</span>
          </div>
          <div className="plugin-detail-sub">
            <span className="plugin-status-line">
              <i className={`plugin-dot is-${tone}`} aria-hidden="true" />
              {status}
            </span>
            <span className="plugin-detail-source">{record.source}</span>
          </div>
          <div className="plugin-detail-meta">
            {record.packageName} · ABI {record.manifest.abiVersion} · {record.manifest.platforms.join(' / ')}
          </div>
        </div>
        <div className="plugin-detail-actions">
          <span className="plugin-enable-control">
            <label htmlFor={switchId}>{record.enabled ? '已启用' : '已停用'}</label>
            <Switch
              id={switchId}
              className="plugin-switch"
              checked={record.enabled}
              disabled={disabled}
              aria-label={`启用插件 ${record.manifest.id}`}
              onCheckedChange={(checked): void => void onAction({ action: checked ? 'enable' : 'disable', pluginId: record.manifest.id })}
            />
          </span>
          <Button type="button" variant="outline" size="sm" className="plugin-btn plugin-btn-sm" disabled={disabled} onClick={() => onUpdate(record)}>
            更新
          </Button>
        </div>
      </header>
    </>
  )
}

const DetailBuilds = ({ record, disabled, onAction }: Pick<PluginDetailProps, 'record' | 'disabled' | 'onAction'>): ReactElement | null =>
  record.pendingBuilds.length ? (
    <section className="plugin-detail-section" aria-label="安装脚本许可">
      <PluginSectionHeading title="安装脚本许可" count={record.pendingBuilds.length} />
      <div className="plugin-build-card">
        <TriangleAlert aria-hidden="true" />
        <div className="plugin-build-copy">
          <strong>批准后插件才会激活</strong>
          等待安装脚本许可：{record.pendingBuilds.join('、')}。
        </div>
        <div className="plugin-build-actions">
          {record.pendingBuilds.map((build) => (
            <Button
              key={build}
              type="button"
              variant="outline"
              size="sm"
              className="plugin-btn plugin-btn-sm"
              disabled={disabled}
              aria-label={`批准构建 ${build}`}
              onClick={() => void onAction({ action: 'approve-builds', pluginId: record.manifest.id, builds: [build] })}
            >
              批准构建 {shortBuild(build)}
            </Button>
          ))}
        </div>
      </div>
    </section>
  ) : null

const DetailSettings = ({ record, active }: Pick<PluginDetailProps, 'record' | 'active'>): ReactElement => {
  const available = usePluginSettingsAvailable(record.manifest.id)
  if (active?.settings.length && available) {
    return (
      <section className="plugin-detail-section" aria-label="插件设置">
        <h2 className="plugin-section-title">设置</h2>
        <div className="plugin-settings-slot">
          <PluginSettings pluginId={record.manifest.id} />
        </div>
      </section>
    )
  }
  if (active?.settings.length) return <PluginActivationError pluginId={record.manifest.id} />
  if (!active && record.manifest.settings.length) {
    return (
      <>
        <PluginActivationError pluginId={record.manifest.id} />
        <section className="plugin-detail-section" aria-label="插件设置">
          <h2 className="plugin-section-title">设置</h2>
          <div className="plugin-form-stub">插件未运行，无法加载设置。</div>
        </section>
      </>
    )
  }
  return <PluginActivationError pluginId={record.manifest.id} />
}

const DetailResources = ({ record, active }: Pick<PluginDetailProps, 'record' | 'active'>): ReactElement | null =>
  active?.resources.length ? (
    <SettingsDetails summary={`插件资源（${active.resources.length}）`} className="plugin-detail-disclosure">
      {active.resources.map((id) => (
        <ResourcePreview key={id} pluginId={record.manifest.id} id={id} />
      ))}
    </SettingsDetails>
  ) : null

const DetailLogs = ({ record, view, disabled, onRetry }: Pick<PluginDetailProps, 'record' | 'view' | 'disabled' | 'onRetry'>): ReactElement => {
  const operations = pluginLatestOperations(view.operations.filter((receipt) => pluginReceiptBelongsTo(receipt, record.manifest.id)))
  return (
    <SettingsDetails summary="操作记录与日志" className="plugin-detail-disclosure">
      <p className="plugin-receipt-source">来源：{record.source}</p>
      {operations.length ? <PluginReceiptList receipts={operations} disabled={disabled} onRetry={onRetry} /> : <p className="plugin-field-help">尚无插件操作记录。</p>}
    </SettingsDetails>
  )
}

/** Installed plugin detail with lifecycle controls, settings, collapsible resources/logs and native-confirmed removal. */
export const PluginManagerDetail = ({ record, view, active, restartRequired, disabled, onAction, onUpdate, onRetry, onBack, onRemoved }: PluginDetailProps): ReactElement => {
  const remove = async (): Promise<void> => {
    const receipt = await onAction({ action: 'remove', pluginId: record.manifest.id })
    if (receipt && !receipt.error) onRemoved()
  }
  return (
    <section className="plugin-page plugin-page-narrow plugin-detail" aria-label={`插件 ${record.manifest.id}`}>
      <DetailHeading record={record} active={active} restartRequired={restartRequired} disabled={disabled} onAction={onAction} onUpdate={onUpdate} onBack={onBack} />
      {restartRequired ? (
        <div className="plugin-detail-banner">
          <PluginNotice tone="warn" icon="warn">
            <strong>需重启应用后生效。</strong>
            已保存 v{record.manifest.version}
            {active ? `，当前运行 v${active.version}` : ''}。重启应用前，下面仍显示当前运行版本的能力。
          </PluginNotice>
        </div>
      ) : null}
      {record.reason ? (
        <div className="plugin-detail-banner">
          <PluginNotice tone="danger" icon="danger" role="alert">
            <strong>插件不可用。</strong>
            {record.reason}
          </PluginNotice>
        </div>
      ) : null}
      <DetailBuilds record={record} disabled={disabled} onAction={onAction} />
      <DetailSettings record={record} active={active} />
      <DetailResources record={record} active={active} />
      <DetailLogs record={record} view={view} disabled={disabled} onRetry={onRetry} />
      <div className="plugin-danger-zone">
        <span>移除后，插件及其设置将不再加载；已保存的文件不会被删除。</span>
        <Button type="button" variant="ghost" size="sm" className="plugin-danger-link" disabled={disabled} onClick={() => void remove()}>
          <Trash2 aria-hidden="true" />
          移除插件…
        </Button>
      </div>
    </section>
  )
}
