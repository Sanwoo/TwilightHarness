/**
 * Module: renderer/plugins/plugin-manager-parts
 * Responsibility: shared presentational chrome for the plugin workspace (headers, notices, rows, section headings).
 * Boundary: presentation only; catalog state and plugin lifecycle actions stay with the workspace controller.
 */
import type { ReactNode } from 'react'
import type { ReactElement } from 'react'
import { ArrowLeft, ChevronRight, CircleAlert, Shield, TriangleAlert } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { cn } from '@workspace/ui/lib/utils'
import { useAppToasts } from '../app/use-app-toasts.tsx'
import type { PluginStatusTone } from './plugin-manager-model.ts'

export interface PluginNoticeProps {
  tone?: 'neutral' | 'warn' | 'danger'
  icon?: 'shield' | 'warn' | 'danger'
  role?: 'alert'
  children: ReactNode
}

/** Neutral settings notice with restrained semantic icon accents instead of tinted alert cards. */
export const PluginNotice = ({ tone: toneInput, icon, role, children }: PluginNoticeProps): ReactElement => {
  const tone = toneInput === undefined ? 'neutral' : toneInput
  const Icon = icon === 'warn' ? TriangleAlert : icon === 'danger' ? CircleAlert : Shield
  return (
    <div className={tone === 'neutral' ? 'plugin-notice' : `plugin-notice is-${tone}`} role={role}>
      <Icon aria-hidden="true" />
      <div className="plugin-notice-body">{children}</div>
    </div>
  )
}

/** Active plugin operation toast with cancellation; visible across workspace views while an operation runs. */
export const PluginOperationStatus = ({ operationId, label, onCancel }: { operationId: string; label?: string | undefined; onCancel: (operationId: string) => void }): null => {
  useAppToasts([
    {
      id: 'plugin-operation',
      role: 'status',
      tone: 'loading',
      message: label ? `正在${label}…` : '正在处理插件操作…',
      actions: [{ label: '取消操作', variant: 'ghost', onClick: () => onCancel(operationId) }],
    },
  ])
  return null
}

/** Section heading with count chip and right-aligned actions, matching the directory layout. */
export const PluginSectionHeading = ({ title, count, children }: { title: string; count: number; children?: ReactNode }): ReactElement => (
  <div className="plugin-section-heading">
    <div className="plugin-section-title-wrap">
      <h2 className="plugin-section-title">{title}</h2>
      <span className="plugin-count-chip">{count}</span>
    </div>
    {children ? <div className="plugin-section-actions">{children}</div> : null}
  </div>
)

/** Shared back action for detail-style plugin views; the toolbar breadcrumb remains the outer navigation source. */
export const PluginBackLink = ({ onBack }: { onBack: () => void }): ReactElement => (
  <Button type="button" variant="ghost" size="sm" className="plugin-back-link" onClick={onBack}>
    <ArrowLeft aria-hidden="true" />
    插件
  </Button>
)

/** View title block used by add, diagnostics and built-in detail pages. */
export const PluginViewHeader = ({ title, subtitle, onBack }: { title: string; subtitle: string; onBack: () => void }): ReactElement => (
  <>
    <PluginBackLink onBack={onBack} />
    <header className="plugin-view-head">
      <h1 className="plugin-view-title" data-plugin-heading tabIndex={-1}>
        {title}
      </h1>
      <p className="plugin-view-sub">{subtitle}</p>
    </header>
  </>
)

/** Two-column directory/menu row with a trailing chevron action revealed on hover or keyboard focus. */
export const PluginDirectoryRow = ({
  icon,
  title,
  description,
  meta,
  tone,
  dot,
  highlight: highlightInput,
  onSelect,
}: {
  icon: ReactElement
  title: string
  description: string
  meta: string
  tone?: 'danger' | undefined
  dot?: PluginStatusTone | undefined
  highlight?: boolean | undefined
  onSelect: () => void
}): ReactElement => {
  const highlight = highlightInput === undefined ? false : highlightInput
  return (
    <button type="button" className={cn('plugin-row', highlight && 'is-highlight')} onClick={onSelect}>
      <span className={cn('plugin-row-icon', tone === 'danger' && 'is-danger')}>{icon}</span>
      <span className="plugin-row-copy">
        <span className="plugin-row-title">{title}</span>
        <span className="plugin-row-desc">{description}</span>
        <span className="plugin-row-meta">
          {dot ? <i className={`plugin-dot is-${dot}`} aria-hidden="true" /> : null}
          <span>{meta}</span>
        </span>
      </span>
      <span className="plugin-row-action" aria-hidden="true">
        <ChevronRight className="plugin-row-chevron" />
      </span>
    </button>
  )
}
