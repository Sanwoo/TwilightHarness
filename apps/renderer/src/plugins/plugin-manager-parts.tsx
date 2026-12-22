/** Presentational sections for plugin sources, catalog records, operation logs and slot resources. */

import type { ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import type { PluginAction, PluginInspection, PluginManagerView, PluginReceipt, PluginRecord } from '@workspace/shared/capabilities'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { pluginRestartRequired, pluginStatusLabel } from './plugin-manager-state.ts'
import { PluginActivationError } from './plugin-runtime.tsx'

const application = { unchanged: '尚未应用', applied: '已生效', 'restart-required': '需重启应用', failed: '失败', unknown: '结果未知，请核对磁盘' } as const

/** Source input, inspect/install actions and inspection summary. */
export const PluginInstallSection = ({
  source,
  disabled,
  inspection,
  onSourceChange,
  onAction,
}: {
  source: string
  disabled: boolean
  inspection: PluginInspection | null
  onSourceChange: (source: string) => void
  onAction: (request: PluginAction) => Promise<void>
}): ReactElement => (
  <section aria-label="安装插件" className="settings-section">
    <h3 className="settings-section-title">安装插件</h3>
    <div className="settings-fields">
      <Field className="settings-field">
        <FieldLabel htmlFor="plugin-source">安装来源</FieldLabel>
        <Input id="plugin-source" aria-label="插件安装来源" value={source} onChange={(event) => onSourceChange(event.target.value)} placeholder="绝对目录或包名@版本" disabled={disabled} />
      </Field>
      {inspection ? <PluginInspectionStatus inspection={inspection} /> : null}
    </div>
    <div className="settings-form-actions">
      <Button
        type="button"
        disabled={disabled || !inspection?.compatible}
        onClick={() => {
          if (inspection) void onAction({ action: 'install', source: inspection.source })
        }}
      >
        安装插件
      </Button>
      <Button
        type="button"
        variant="ghost"
        className="settings-quiet-action"
        disabled={disabled || !source.trim()}
        onClick={() => {
          void onAction({ action: 'inspect', source: source.trim() })
        }}
      >
        {inspection ? '重新检查' : '检查来源'}
      </Button>
    </div>
  </section>
)

/** Compatibility summary for the currently inspected plugin source. */
export const PluginInspectionStatus = ({ inspection }: { inspection: PluginInspection }): ReactElement => (
  <div role="status" className="settings-inspect-line">
    <span className="settings-row-name">
      {inspection.packageName} · {inspection.manifest.version}
    </span>
    <span className="settings-row-meta">
      ABI {inspection.manifest.abiVersion} · {inspection.manifest.platforms.join(' / ')}
      {inspection.reason ? ` · ${inspection.reason}` : ' · 兼容'}
    </span>
    <span className="settings-row-meta break-all">{inspection.source}</span>
  </div>
)

/** Active operation notice with cancellation control. */
export const PluginOperationStatus = ({ operationId, onCancel }: { operationId: string; onCancel: (operationId: string) => void }): ReactElement => (
  <div className="settings-item-row">
    <span className="settings-item-copy">
      <span role="status" className="settings-row-name">
        正在处理插件操作…
      </span>
    </span>
    <Button type="button" variant="ghost" size="sm" className="settings-text-action" onClick={() => onCancel(operationId)}>
      取消操作
    </Button>
  </div>
)

/** Activation errors for plugins absent from the current catalog. */
export const PluginActivationErrors = ({ activationErrors, view }: { activationErrors: Readonly<Record<string, string>>; view: PluginManagerView | null }): ReactElement => (
  <>
    {Object.keys(activationErrors)
      .filter((id) => !view?.plugins.some((record) => record.manifest.id === id))
      .map((id) => (
        <PluginActivationError key={id} pluginId={id} />
      ))}
  </>
)

/** Installed plugin inventory; rows open the plugin detail and exposes its settings. */
export const PluginCatalogList = ({ view, onOpen }: { view: PluginManagerView | null; onOpen: (record: PluginRecord) => void }): ReactElement => {
  if (!view) return <p className="settings-status-line">正在读取已安装插件…</p>
  if (!view.plugins.length) return <p className="settings-status-line">尚未安装外部插件。</p>
  return (
    <div className="settings-list">
      {view.plugins.map((record) => {
        const active = view.active.find((row) => row.id === record.manifest.id)
        const restartRequired = pluginRestartRequired(view, record, active)
        return (
          <button key={record.manifest.id} type="button" className="settings-list-row" onClick={() => onOpen(record)}>
            <span className="settings-row-copy">
              <span className="settings-row-name">
                {record.manifest.id} <span className="settings-row-meta">{record.manifest.version}</span>
              </span>
              <span className={restartRequired ? 'settings-row-meta is-warning' : 'settings-row-meta'}>{pluginStatusLabel(record, active, restartRequired)}</span>
            </span>
            <ChevronRight aria-hidden="true" className="settings-row-chevron" />
          </button>
        )
      })}
    </div>
  )
}

/** Enable, update and remove actions for one installed plugin detail. */
export const PluginRecordActions = ({
  record,
  disabled,
  onAction,
  onUpdate,
}: {
  record: PluginRecord
  disabled: boolean
  onAction: (request: PluginAction) => Promise<void>
  onUpdate: (record: PluginRecord) => void
}): ReactElement => (
  <span className="settings-row-actions">
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="settings-text-action"
      disabled={disabled}
      onClick={() => {
        void onAction({ action: record.enabled ? 'disable' : 'enable', pluginId: record.manifest.id })
      }}
    >
      {record.enabled ? '停用' : '启用'}
    </Button>
    <Button type="button" variant="ghost" size="sm" className="settings-text-action" disabled={disabled} onClick={() => onUpdate(record)}>
      更新
    </Button>
  </span>
)

/** Pending install-script approvals for one plugin record. */
export const PluginPendingBuilds = ({ record, disabled, onAction }: { record: PluginRecord; disabled: boolean; onAction: (request: PluginAction) => Promise<void> }): ReactElement | null =>
  record.pendingBuilds.length ? (
    <section aria-label="安装脚本许可" className="settings-section">
      <h3 className="settings-section-title">安装脚本许可</h3>
      <p className="settings-status-line">等待安装脚本许可：{record.pendingBuilds.join(', ')}</p>
      <div className="settings-inline-actions">
        {record.pendingBuilds.map((build) => (
          <Button
            key={build}
            aria-label={`批准构建 ${build}`}
            title={build}
            type="button"
            variant="ghost"
            size="sm"
            className="settings-text-action"
            disabled={disabled}
            onClick={() => {
              void onAction({ action: 'approve-builds', pluginId: record.manifest.id, builds: [build] })
            }}
          >
            批准构建 {build.match(/^(@[^/]+\/[^@]+|[^@]+)@/)?.[1] ?? build}
          </Button>
        ))}
      </div>
    </section>
  ) : null

/** Collapsible operation receipts and retry controls. */
export const PluginOperationLogs = ({
  operations,
  source,
  logsOpen,
  setLogsOpen,
  disabled,
  onRetry,
}: {
  operations: readonly PluginReceipt[]
  source?: string
  logsOpen: boolean
  setLogsOpen: (open: boolean) => void
  disabled: boolean
  onRetry: (receipt: PluginReceipt) => void
}): ReactElement => (
  <details className="settings-details" onToggle={(event) => setLogsOpen(event.currentTarget.open)}>
    <summary>
      <span>操作记录与日志</span>
      <ChevronDown aria-hidden="true" className="settings-details-chevron" />
    </summary>
    <div className="settings-details-body">
      {logsOpen && source ? <p className="settings-status-line">来源：{source}</p> : null}
      {logsOpen &&
        operations
          .slice()
          .reverse()
          .map((receipt) => <PluginReceiptItem key={receipt.operationId} receipt={receipt} disabled={disabled} onRetry={onRetry} />)}
      {logsOpen && !operations.length ? <p className="settings-status-line">尚无插件操作记录。</p> : null}
    </div>
  </details>
)

/** One plugin operation receipt with package output and retry action. */
const PluginReceiptItem = ({ receipt, disabled, onRetry }: { receipt: PluginReceipt; disabled: boolean; onRetry: (receipt: PluginReceipt) => void }): ReactElement => (
  <article className="settings-receipt">
    <p>
      {receipt.request.action} · {receipt.phase} · {receipt.stage} · {application[receipt.application]} · {receipt.changed ? '有变更' : '无变更'}
    </p>
    <p className="settings-receipt-meta break-all">{receipt.operationId}</p>
    {receipt.error ? (
      <p role="alert" className="settings-status-line is-error">
        {receipt.error.code}: {receipt.error.message}
      </p>
    ) : null}
    {receipt.packageResult ? (
      <pre className="settings-code-block">
        {receipt.packageResult.output || `进程 ${receipt.packageResult.status} · exit ${receipt.packageResult.exitCode}`}
        {receipt.packageResult.truncated ? '\n（日志已截断）' : ''}
      </pre>
    ) : null}
    {receipt.phase === 'settled' && receipt.error ? (
      <div className="settings-inline-actions">
        <Button type="button" variant="ghost" size="sm" className="settings-text-action" disabled={disabled} onClick={() => onRetry(receipt)}>
          重试
        </Button>
      </div>
    ) : null}
  </article>
)
