/**
 * Module: renderer/settings/settings-list-row
 * Responsibility: shared Item/Button list and service rows for settings inventory views.
 * Boundary: presentational rows with explicit disabled/select state; callers own navigation and mutations.
 */
import type { ButtonHTMLAttributes, ReactElement, ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { Item, ItemActions, ItemContent } from '@workspace/ui/components/item'
import { cn } from '@workspace/ui/lib/utils'

interface SettingsListRowProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'onClick' | 'children' | 'content'> {
  onSelect: () => void
  content: ReactNode
  trailing?: ReactNode
}

/** Official Item row backed by a button with standard trailing chevron or custom trailing content. */
export const SettingsListRow = ({ onSelect, content, trailing, className, ...props }: SettingsListRowProps): ReactElement => (
  <Item asChild variant="default" size="sm" className={cn('settings-list-row', className)}>
    <button type="button" {...props} onClick={onSelect}>
      <ItemContent className="settings-row-copy">{content}</ItemContent>
      {trailing === null ? null : (
        <ItemActions className="settings-row-actions">{trailing === undefined ? <ChevronRight aria-hidden="true" className="settings-row-chevron" /> : trailing}</ItemActions>
      )}
    </button>
  </Item>
)

/** Two-column service row (name, description, chevron) built on the official Item primitive. */
export const SettingsServiceRow = ({ name, description, onSelect, disabled: disabledInput }: { name: ReactNode; description: ReactNode; onSelect: () => void; disabled?: boolean }): ReactElement => {
  const disabled = disabledInput === undefined ? false : disabledInput
  return (
    <Item asChild variant="default" size="sm" className="settings-service-row">
      <button type="button" disabled={disabled} onClick={onSelect}>
        <span className="settings-service-name">{name}</span>
        <span className="settings-row-meta">{description}</span>
        <ChevronRight aria-hidden="true" className="settings-row-chevron" />
      </button>
    </Item>
  )
}
