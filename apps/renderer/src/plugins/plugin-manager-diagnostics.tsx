/**
 * Module: renderer/plugins/plugin-manager-diagnostics
 * Responsibility: actionable activation/operation issues and collapsible raw receipt diagnostics.
 * Boundary: presentation only; activation refresh and receipt retry callbacks are supplied by the workspace controller.
 */
import type { ReactElement } from 'react'
import { CircleAlert, CircleCheck } from 'lucide-react'
import type { PluginAction, PluginHookDiagnostic, PluginManagerView, PluginReceipt, PluginRetainedCredential } from '@workspace/shared/capabilities'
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
  onAction: (request: PluginAction) => void
  onBack: () => void
}

const diagnosticTimeFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })

const RetainedCredentials = ({ items, disabled, onAction }: { items: readonly PluginRetainedCredential[]; disabled: boolean; onAction: (request: PluginAction) => void }): ReactElement | null => {
  if (!items.length) return null
  return (
    <section className="plugin-detail-section" aria-label="保留凭据">
      <PluginSectionHeading title="保留凭据" count={items.length} />
      <ul className="plugin-flow-list">
        {items.map((item) => (
          <li key={item.pluginId}>
            <span>
              <strong className="plugin-mono">{item.pluginId}</strong> · MCP 秘密 {item.secretRefCount} 项 · OAuth 授权 {item.oauthKeyCount} 项
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="plugin-btn plugin-btn-sm"
              disabled={disabled}
              onClick={() => onAction({ action: 'clear-retained-credentials', pluginId: item.pluginId })}
            >
              清除保留凭据…
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}

const HookDiagnostics = ({ items }: { items: readonly PluginHookDiagnostic[] }): ReactElement | null => {
  if (!items.length) return null
  return (
    <section className="plugin-detail-section" aria-label="Hook 诊断">
      <PluginSectionHeading title="Hook 诊断" count={items.length} />
      <p className="plugin-field-help">来自插件 Hook 的失败输出（不可信数据，不包含环境变量配置）。</p>
      <ul className="plugin-flow-list">
        {items.map((item, index) => (
          <li key={`${item.pluginId}:${item.event}:${item.at}:${index}`}>
            <span>
              <strong className="plugin-mono">{item.pluginId}</strong> · {item.event} · {item.count} 次 · {diagnosticTimeFormat.format(new Date(item.at))}
            </span>
            <span className="plugin-detail-meta">{item.message}</span>
          </li>
        ))}
      </ul>
    </section>
  )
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
export const PluginManagerDiagnostics = ({ view, activationErrors, activationLoading, disabled, onRetryActivation, onRetryReceipt, onAction, onBack }: PluginDiagnosticsProps): ReactElement => {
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
      <RetainedCredentials items={view?.retainedCredentials ?? []} disabled={disabled} onAction={onAction} />
      <HookDiagnostics items={view?.hookDiagnostics ?? []} />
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
