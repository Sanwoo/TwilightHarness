/**
 * Module: renderer/settings/settings-feedback
 * Responsibility: shared inline status line and quiet text action button for settings and plugin panels.
 * Boundary: presentational controls only; callers own state, validation and mutations.
 */
import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'

/** Inline status or error paragraph with the shared settings status styling and ARIA role. */
export const SettingsStatusLine = ({ error = false, children }: { error?: boolean; children: ReactNode }): ReactElement => (
  <p role={error ? 'alert' : 'status'} className={error ? 'settings-status-line is-error' : 'settings-status-line'}>
    {children}
  </p>
)

/** Ghost small text action with optional danger tone and composed extra classes. */
export const SettingsTextButton = ({ danger = false, className, ...props }: Omit<ComponentProps<typeof Button>, 'type' | 'variant' | 'size'> & { danger?: boolean }): ReactElement => (
  <Button type="button" variant="ghost" size="sm" className={`settings-text-action${danger ? 'is-danger' : ''}${className ? ` ${className}` : ''}`} {...props} />
)

/** Quiet ghost action used for secondary inline setting controls. */
export const SettingsQuietButton = ({ className, ...props }: Omit<ComponentProps<typeof Button>, 'type' | 'variant'>): ReactElement => (
  <Button type="button" variant="ghost" className={`settings-quiet-action${className ? ` ${className}` : ''}`} {...props} />
)

/** Label, optional description and trailing switch with matching checkbox semantics. */
export const SettingsSwitchRow = ({
  id,
  label,
  description,
  descriptionId,
  checked,
  disabled = false,
  onChange,
}: {
  id: string
  label: string
  description?: string
  descriptionId?: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}): ReactElement => (
  <div className="settings-item-row">
    <span className="settings-item-copy">
      <label className="settings-row-name" htmlFor={id}>
        {label}
      </label>
      {description ? (
        <span className="settings-item-desc" id={descriptionId}>
          {description}
        </span>
      ) : null}
    </span>
    <Checkbox
      id={id}
      aria-label={label}
      aria-describedby={descriptionId}
      className="settings-switch"
      checked={checked}
      disabled={disabled}
      onCheckedChange={(value): void => onChange(value === true)}
    />
  </div>
)
