/** Presentational sections for plugin sources, catalog records, operation logs and slot resources. */

import type { ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import type { PluginAction, PluginInspection, PluginManagerView, PluginReceipt, PluginRecord } from '@workspace/shared/capabilities'
import { PluginActivationError, PluginSettings } from './plugin-runtime.tsx'
import { ResourcePreview } from './plugin-resource-preview.tsx'

const application = { unchanged: '尚未应用', applied: '已生效', 'restart-required': '需重启应用', failed: '失败', unknown: '结果未知，请核对磁盘' } as const

/** Source input and inspect/install actions for the plugin manager. */
export const PluginSourceControls = ({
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
  <div className="flex flex-wrap items-end gap-3">
    <label className="flex min-w-48 flex-1 flex-col gap-2 text-sm">
      安装来源
      <Input aria-label="插件安装来源" value={source} onChange={(event) => onSourceChange(event.target.value)} placeholder="绝对目录或包名@版本" disabled={disabled} />
    </label>
    <Button
      variant="outline"
      disabled={disabled || !source.trim()}
      onClick={() => {
        void onAction({ action: 'inspect', source: source.trim() })
      }}
    >
      检查来源
    </Button>
    <Button
      disabled={disabled || !inspection?.compatible}
      onClick={() => {
        if (inspection) void onAction({ action: 'install', source: inspection.source })
      }}
    >
      安装插件
    </Button>
  </div>
)

/** Compatibility summary for the currently inspected plugin source. */
export const PluginInspectionStatus = ({ inspection }: { inspection: PluginInspection }): ReactElement => (
  <p role="status" className="text-sm break-all">
    {inspection.packageName} · {inspection.manifest.version} · ABI {inspection.manifest.abiVersion} · {inspection.manifest.platforms.join(' / ')}
    {inspection.reason ? ` · ${inspection.reason}` : ' · 兼容'}
    <br />
    {inspection.source}
  </p>
)

/** Active operation notice with cancellation control. */
export const PluginOperationStatus = ({ operationId, onCancel }: { operationId: string; onCancel: (operationId: string) => void }): ReactElement => (
  <div className="flex items-center gap-3">
    <p role="status" className="text-sm">
      正在处理插件操作…
    </p>
    <Button variant="outline" onClick={() => onCancel(operationId)}>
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

/** Render installed plugin records plus empty and protected module notices. */
export const PluginCatalogList = ({
  view,
  disabled,
  onAction,
  onUpdate,
}: {
  view: PluginManagerView | null
  disabled: boolean
  onAction: (request: PluginAction) => Promise<void>
  onUpdate: (record: PluginRecord) => void
}): ReactElement => (
  <div className="flex flex-col gap-4">
    {view?.plugins.map((record) => {
      const active = view.active.find((row) => row.id === record.manifest.id)
      return (
        <PluginRecordCard
          key={record.manifest.id}
          record={record}
          active={active}
          restartRequired={view.restartRequired.includes(record.manifest.id) || (!!active && (!record.enabled || active.version !== record.manifest.version))}
          disabled={disabled}
          onAction={onAction}
          onUpdate={onUpdate}
        />
      )
    })}
    {view && !view.plugins.length ? <p className="text-muted-foreground text-sm">尚未安装外部插件。</p> : null}
    {view ? <p className="text-muted-foreground text-xs">受保护模块：{view.protectedIds.join('、')}</p> : null}
  </div>
)

/** One installed plugin record with lifecycle actions and attached settings. */
const PluginRecordCard = ({
  record,
  active,
  restartRequired,
  disabled,
  onAction,
  onUpdate,
}: {
  record: PluginRecord
  active: PluginManagerView['active'][number] | undefined
  restartRequired: boolean
  disabled: boolean
  onAction: (request: PluginAction) => Promise<void>
  onUpdate: (record: PluginRecord) => void
}): ReactElement => (
  <article aria-label={`插件 ${record.manifest.id}`} className="rounded-lg border p-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h3 className="font-medium">
          {record.manifest.id} <span className="text-muted-foreground text-sm">{record.manifest.version}</span>
        </h3>
        <p className="text-muted-foreground mt-1 text-sm">
          {record.enabled ? '已保存启用' : '已保存停用'} · {active ? `运行中 ${active.version}` : '未运行'}
          {restartRequired ? ' · 需重启' : ''}
        </p>
      </div>
      <PluginRecordActions record={record} disabled={disabled} onAction={onAction} onUpdate={onUpdate} />
    </div>
    <p className="text-muted-foreground mt-3 text-xs break-all">{record.source}</p>
    {active ? (
      <div className="mt-4 flex flex-col gap-3">
        <PluginSettings pluginId={record.manifest.id} />
        {active.resources.map((id) => (
          <ResourcePreview key={id} pluginId={record.manifest.id} id={id} />
        ))}
      </div>
    ) : null}
    {record.reason ? (
      <p role="alert" className="mt-2 text-sm">
        {record.reason}
      </p>
    ) : null}
    <PluginPendingBuilds record={record} disabled={disabled} onAction={onAction} />
  </article>
)

/** Enable, update and remove actions for one installed plugin. */
const PluginRecordActions = ({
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
  <div className="flex flex-wrap gap-2">
    <Button
      variant="outline"
      disabled={disabled}
      onClick={() => {
        void onAction({ action: record.enabled ? 'disable' : 'enable', pluginId: record.manifest.id })
      }}
    >
      {record.enabled ? '停用' : '启用'}
    </Button>
    <Button variant="outline" disabled={disabled} onClick={() => onUpdate(record)}>
      更新
    </Button>
    <Button
      variant="outline"
      disabled={disabled}
      onClick={() => {
        void onAction({ action: 'remove', pluginId: record.manifest.id })
      }}
    >
      移除
    </Button>
  </div>
)

/** Pending install-script approvals for one plugin record. */
const PluginPendingBuilds = ({ record, disabled, onAction }: { record: PluginRecord; disabled: boolean; onAction: (request: PluginAction) => Promise<void> }): ReactElement | null =>
  record.pendingBuilds.length ? (
    <div className="mt-3 flex flex-col items-start gap-2">
      <p className="text-sm break-all">等待安装脚本许可：{record.pendingBuilds.join(', ')}</p>
      {record.pendingBuilds.map((build) => (
        <Button
          key={build}
          aria-label={`批准构建 ${build}`}
          title={build}
          variant="outline"
          className="h-auto max-w-full justify-start py-2 text-left wrap-anywhere whitespace-normal"
          disabled={disabled}
          onClick={() => {
            void onAction({ action: 'approve-builds', pluginId: record.manifest.id, builds: [build] })
          }}
        >
          批准构建 {build.match(/^(@[^/]+\/[^@]+|[^@]+)@/)?.[1] ?? build}
        </Button>
      ))}
    </div>
  ) : null

/** Collapsible operation receipts and retry controls. */
export const PluginOperationLogs = ({
  view,
  logsOpen,
  setLogsOpen,
  disabled,
  onRetry,
}: {
  view: PluginManagerView | null
  logsOpen: boolean
  setLogsOpen: (open: boolean) => void
  disabled: boolean
  onRetry: (receipt: PluginReceipt) => void
}): ReactElement => (
  <details onToggle={(event) => setLogsOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-sm font-medium">操作记录与日志</summary>
    <div className="mt-3 flex flex-col gap-3">
      {logsOpen &&
        view?.operations
          .slice()
          .reverse()
          .map((receipt) => <PluginReceiptItem key={receipt.operationId} receipt={receipt} disabled={disabled} onRetry={onRetry} />)}
    </div>
  </details>
)

/** One plugin operation receipt with package output and retry action. */
const PluginReceiptItem = ({ receipt, disabled, onRetry }: { receipt: PluginReceipt; disabled: boolean; onRetry: (receipt: PluginReceipt) => void }): ReactElement => (
  <article className="rounded-md border p-3 text-sm">
    <p>
      {receipt.request.action} · {receipt.phase} · {receipt.stage} · {application[receipt.application]} · {receipt.changed ? '有变更' : '无变更'}
    </p>
    <p className="text-muted-foreground mt-1 text-xs break-all">{receipt.operationId}</p>
    {receipt.error ? (
      <p className="mt-2 break-words">
        {receipt.error.code}: {receipt.error.message}
      </p>
    ) : null}
    {receipt.packageResult ? (
      <pre className="mt-2 max-h-56 overflow-auto text-xs whitespace-pre-wrap">
        {receipt.packageResult.output || `进程 ${receipt.packageResult.status} · exit ${receipt.packageResult.exitCode}`}
        {receipt.packageResult.truncated ? '\n（日志已截断）' : ''}
      </pre>
    ) : null}
    {receipt.phase === 'settled' && receipt.error ? (
      <Button className="mt-2" variant="outline" disabled={disabled} onClick={() => onRetry(receipt)}>
        重试
      </Button>
    ) : null}
  </article>
)
