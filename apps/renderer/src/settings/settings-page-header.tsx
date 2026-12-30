/**
 * Module: renderer/settings/settings-page-header
 * Responsibility: shared top-level settings page title row matching the system permissions reference.
 * Boundary: presentational header only; actions and focus ownership stay with callers.
 */
import type { ReactElement, ReactNode, RefObject } from 'react'

/** Top-level page title aligned with the settings category navigation. */
export const SettingsPageHeader = ({ title, id, headingRef, action }: { title: string; id?: string; headingRef?: RefObject<HTMLHeadingElement | null>; action?: ReactNode }): ReactElement => (
  <header className="settings-view-head is-top">
    <div className="settings-section-head">
      <h2 id={id} ref={headingRef} tabIndex={headingRef ? -1 : undefined} className="settings-page-title">
        {title}
      </h2>
      {action}
    </div>
  </header>
)
