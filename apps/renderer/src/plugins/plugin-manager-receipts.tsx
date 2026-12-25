/**
 * Module: renderer/plugins/plugin-manager-receipts
 * Responsibility: expandable operation receipts with package output, errors and retry controls.
 * Boundary: presentation and local disclosure state; retry callbacks remain owned by the workspace controller.
 */
import type { ReactElement } from 'react'
import { Package, Power, RefreshCw, Search, Trash2, Wrench } from 'lucide-react'
import type { PluginReceipt } from '@workspace/shared/capabilities'
import type { LucideIcon } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { Disclosure } from '@workspace/ui/composites/disclosure'
import { pluginReceiptApplicationLabel, pluginReceiptApplicationTone, pluginReceiptLabel, pluginReceiptRetryable, pluginReceiptTime } from './plugin-manager-model.ts'

const actionIcons: Record<string, LucideIcon> = {
  install: Package,
  update: RefreshCw,
  'approve-builds': Wrench,
  remove: Trash2,
  enable: Power,
  disable: Power,
  inspect: Search,
  list: Search,
}

const receiptSource = (receipt: PluginReceipt): string | undefined => receipt.request.source ?? receipt.inspection?.source

const ReceiptDetail = ({ receipt, disabled, onRetry }: { receipt: PluginReceipt; disabled: boolean; onRetry: (receipt: PluginReceipt) => void }): ReactElement => {
  const source = receiptSource(receipt)
  const packageResult = receipt.packageResult
  return (
    <div className="plugin-receipt-detail">
      <p className="plugin-receipt-operation">{receipt.operationId}</p>
      {source ? (
        <div className="plugin-source-box">
          <span>来源</span>
          <code>{source}</code>
        </div>
      ) : null}
      {receipt.error ? (
        <p role="alert" className="plugin-receipt-error">
          <strong>{receipt.error.code}</strong> {receipt.error.message}
        </p>
      ) : null}
      {packageResult ? (
        <div>
          <p className="plugin-receipt-output-label">包管理器输出</p>
          <pre className="plugin-code-block">
            {packageResult.output || `进程 ${packageResult.status} · exit ${packageResult.exitCode}`}
            {packageResult.truncated ? '\n（日志已截断）' : ''}
          </pre>
        </div>
      ) : null}
      {pluginReceiptRetryable(receipt) ? (
        <div className="plugin-receipt-actions">
          <Button type="button" variant="outline" size="sm" className="plugin-btn plugin-btn-sm" disabled={disabled} onClick={() => onRetry(receipt)}>
            重试
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/** One expandable receipt row; failed settled operations open by default so retry stays discoverable. */
const ReceiptItem = ({ receipt, disabled, onRetry }: { receipt: PluginReceipt; disabled: boolean; onRetry: (receipt: PluginReceipt) => void }): ReactElement => {
  const tone = pluginReceiptApplicationTone(receipt.application)
  const label = pluginReceiptApplicationLabel(receipt.application)
  const ActionIcon = actionIcons[receipt.request.action] ?? Search
  return (
    <Disclosure
      defaultOpen={pluginReceiptRetryable(receipt)}
      className="plugin-receipt"
      triggerClassName="plugin-receipt-trigger"
      contentClassName="plugin-receipt-content"
      summary={
        <>
          <span className={`plugin-receipt-icon is-${tone}`}>
            <ActionIcon aria-hidden="true" />
          </span>
          <span className="plugin-receipt-copy">
            <span className="plugin-receipt-title">
              <code>{receipt.request.action}</code>
              <span>·</span>
              <span>{pluginReceiptLabel(receipt)}</span>
            </span>
            <span className="plugin-receipt-meta">
              {pluginReceiptTime(receipt.startedAt)} · {receipt.request.action} · {receipt.phase} · {receipt.stage} · {label} · {receipt.changed ? '有变更' : '无变更'}
            </span>
          </span>
          <span className="plugin-receipt-status">
            <i className={`plugin-dot is-${tone}`} aria-hidden="true" />
            {label}
          </span>
        </>
      }
    >
      <ReceiptDetail receipt={receipt} disabled={disabled} onRetry={onRetry} />
    </Disclosure>
  )
}

/** Newest-first receipt list shared by plugin detail logs and the errors/logs view. */
export const PluginReceiptList = ({ receipts, disabled, onRetry }: { receipts: readonly PluginReceipt[]; disabled: boolean; onRetry: (receipt: PluginReceipt) => void }): ReactElement => (
  <div className="plugin-receipt-list">
    {receipts.map((receipt) => (
      <ReceiptItem key={receipt.operationId} receipt={receipt} disabled={disabled} onRetry={onRetry} />
    ))}
  </div>
)
