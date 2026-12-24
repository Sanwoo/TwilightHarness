/**
 * Module: renderer/settings/settings-details
 * Responsibility: collapsible advanced settings disclosure with shared summary chrome.
 * Boundary: presentation only; children own all field state and actions.
 */
import type { ReactElement, ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'

/** Shared `<details>` shell used by advanced settings panels. */
export const SettingsDetails = ({ summary, onToggle, children }: { summary: ReactNode; onToggle?: (event: React.SyntheticEvent<HTMLDetailsElement>) => void; children: ReactNode }): ReactElement => (
  <details className="settings-details" onToggle={onToggle}>
    <summary>
      <span>{summary}</span>
      <ChevronDown aria-hidden="true" className="settings-details-chevron" />
    </summary>
    <div className="settings-details-body">{children}</div>
  </details>
)
