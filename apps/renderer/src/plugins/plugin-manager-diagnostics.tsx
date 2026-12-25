/**
 * Module: renderer/plugins/plugin-manager-diagnostics
 * Responsibility: actionable activation/operation issues and collapsible raw receipt diagnostics.
 * Boundary: presentation only; activation refresh and receipt retry callbacks are supplied by the workspace controller.
 */
import type { ReactElement } from 'react'
import { CircleAlert, CircleCheck } from 'lucide-react'
import type { PluginManagerView, PluginReceipt } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { SettingsDetails } from '../settings/settings-details.tsx'
import { PluginSectionHeading, PluginViewHeader } from './plugin-manager-parts.tsx'
import { PluginReceiptList } from './plugin-manager-receipts.tsx'
import { pluginIssueItems, pluginLatestOperations, pluginReceiptRetryable, type PluginIssueItem } from './plugin-manager-model.ts'

interface PluginDiagnosticsProps {
  view: PluginManagerView | null
  activationErrors: Readonly<Record<string, string>>
  activationLoading: boolean
  disabled: boolean
  onRetryActivation: () => void
  onRetryReceipt: (receipt: PluginReceipt) => void
  onBack: () => void
}

const IssueCard = ({
  issue,
  activationLoading,
  disabled,
  onRetryActivation,
  onRetryReceipt,
}: {
  issue: PluginIssueItem
  activationLoading: boolean
  disabled: boolean
  onRetryActivation: () => void
  onRetryReceipt: (receipt: PluginReceipt) => void
}): ReactElement => {
  const receipt = issue.receipt
  return (
    <article className="plugin-issue-card">
      <CircleAlert aria-hidden="true" />
      <div className="plugin-issue-copy">
        <p className="plugin-issue-title">
          <span className="plugin-mono">{issue.title}</span> · {issue.kind === 'activation' ? '插件客户端加载失败' : receipt?.phase === 'unknown' ? '结果未知' : '操作失败'}
        </p>
        <p className="plugin-issue-desc">{issue.description}</p>
      </div>
      <div className="plugin-issue-actions">
        {issue.kind === 'activation' && issue.activationId ? (
          <Button type="button" variant="outline" size="sm" className="plugin-btn plugin-btn-sm" disabled={activationLoading} onClick={onRetryActivation}>
            重试插件 {issue.activationId}
          </Button>
        ) : receipt && pluginReceiptRetryable(receipt) ? (
          <Button type="button" variant="outline" size="sm" className="plugin-btn plugin-btn-sm" disabled={disabled} onClick={() => onRetryReceipt(receipt)}>
            重试
          </Button>
        ) : null}
      </div>
    </article>
  )
}

/** Issues and diagnostics view; unresolved problems stay above collapsed raw receipts for support checks. */
export const PluginManagerDiagnostics = ({ view, activationErrors, activationLoading, disabled, onRetryActivation, onRetryReceipt, onBack }: PluginDiagnosticsProps): ReactElement => {
  const operations = pluginLatestOperations(view?.operations ?? [])
  const issues = pluginIssueItems(activationErrors, view?.operations ?? [])
  return (
    <section className="plugin-page plugin-page-medium plugin-diagnostics" aria-label="问题与诊断">
      <PluginViewHeader title="问题与诊断" subtitle="插件激活错误与未解决的操作问题。失败项可直接重试。" onBack={onBack} />
      <section className="plugin-detail-section" aria-label="需要处理">
        <PluginSectionHeading title="需要处理" count={issues.length} />
        {issues.length ? (
          <div className="plugin-issue-list">
            {issues.map((issue) => (
              <IssueCard key={issue.key} issue={issue} activationLoading={activationLoading} disabled={disabled} onRetryActivation={onRetryActivation} onRetryReceipt={onRetryReceipt} />
            ))}
          </div>
        ) : (
          <div className="plugin-clean-state">
            <CircleCheck aria-hidden="true" />
            <div>
              <strong>没有需要处理的问题。</strong>
              <span>操作诊断记录保留在下方，可展开查看。</span>
            </div>
          </div>
        )}
      </section>
      <section className="plugin-detail-section" aria-label="操作记录">
        {operations.length ? (
          <SettingsDetails summary={`全部操作记录（${operations.length}）`} className="plugin-diagnostics-disclosure">
            <PluginReceiptList receipts={operations} disabled={disabled} onRetry={onRetryReceipt} />
          </SettingsDetails>
        ) : (
          <>
            <PluginSectionHeading title="操作记录" count={0} />
            <p className="plugin-field-help">尚无插件操作记录。</p>
          </>
        )}
      </section>
    </section>
  )
}
