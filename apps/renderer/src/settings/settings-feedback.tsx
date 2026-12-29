/**
 * Module: renderer/settings/settings-feedback
 * Responsibility: shared inline status line and quiet text action button for settings and plugin panels.
 * Boundary: presentational controls only; callers own state, validation and mutations.
 */
import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { Switch } from '@workspace/ui/components/switch'
import { cn } from '@workspace/ui/lib/utils'

/** Skeleton block for settings content while its initial read is pending. */
export const SettingsLoadingSkeleton = ({ label, rows = 2, className }: { label: string; rows?: number; className?: string }): ReactElement => (
  <div role="status" aria-busy="true" aria-label={label} className={cn('flex flex-col gap-3', className)}>
    <Skeleton className="h-4 w-32" />
    {Array.from({ length: rows }, (_, index) => (
      <Skeleton key={index} className="h-10 w-full" />
    ))}
  </div>
)

/** Inline status or error paragraph with the shared settings status styling and ARIA role. */
export const SettingsStatusLine = ({ error = false, children }: { error?: boolean; children: ReactNode }): ReactElement => (
  <p role={error ? 'alert' : 'status'} className={error ? 'settings-status-line is-error' : 'settings-status-line'}>
    {children}
  </p>
)

/** Ghost small text action with optional danger tone and composed extra classes. */
export const SettingsTextButton = ({ danger = false, className, ...props }: Omit<ComponentProps<typeof Button>, 'type' | 'variant' | 'size'> & { danger?: boolean }): ReactElement => (
  <Button type="button" variant="ghost" size="sm" className={cn('settings-text-action', danger && 'is-danger', className)} {...props} />
)

/** Quiet ghost action used for secondary inline setting controls. */
export const SettingsQuietButton = ({ className, ...props }: Omit<ComponentProps<typeof Button>, 'type' | 'variant'>): ReactElement => (
  <Button type="button" variant="ghost" className={cn('settings-quiet-action', className)} {...props} />
)

/** Label, optional description and trailing switch control. */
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
    <Switch id={id} aria-label={label} aria-describedby={descriptionId} checked={checked} disabled={disabled} onCheckedChange={onChange} />
  </div>
)
