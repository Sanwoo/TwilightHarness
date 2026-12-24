/**
 * Module: renderer/settings/settings-details
 * Responsibility: collapsible advanced settings disclosure with shared summary chrome.
 * Boundary: presentation only; children own all field state and actions.
 */
import type { ReactElement, ReactNode } from 'react'
import { Disclosure } from '@workspace/ui/composites/disclosure'

/** Shared collapsible shell used by collapsed settings panels; hidden fields stay mounted for native validation. */
export const SettingsDetails = ({
  summary,
  open,
  defaultOpen,
  onOpenChange,
  className,
  children,
}: {
  summary: ReactNode
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string | undefined
  children: ReactNode
}): ReactElement => (
  <Disclosure
    summary={<span>{summary}</span>}
    open={open}
    defaultOpen={defaultOpen}
    onOpenChange={onOpenChange}
    className={className ? `settings-details ${className}` : 'settings-details'}
    contentClassName="settings-details-body"
    forceMount
  >
    {children}
  </Disclosure>
)
