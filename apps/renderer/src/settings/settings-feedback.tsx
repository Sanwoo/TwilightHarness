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
export const SettingsLoadingSkeleton = ({ label, rows: rowsInput, className }: { label: string; rows?: number; className?: string }): ReactElement => {
  const rows = rowsInput === undefined ? 2 : rowsInput
  return (
    <div role="status" aria-busy="true" aria-label={label} className={cn('flex flex-col gap-3', className)}>
      <Skeleton className="h-7 w-32" />
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-12 w-full" />
      ))}
    </div>
  )
}

/** Full-row skeleton matching item/list row height, copy block and trailing action/chevron geometry. */
export const SettingsRowSkeleton = ({
  label,
  rows: rowsInput,
  variant: variantInput,
}: {
  label: string
  rows?: number
  variant?: 'item' | 'list' | 'control' | 'switch' | 'list-switch'
}): ReactElement => {
  const rows = rowsInput === undefined ? 1 : rowsInput
  const variant = variantInput === undefined ? 'item' : variantInput
  return (
    <div role="status" aria-busy="true" aria-label={label} className={variant === 'list' || variant === 'list-switch' ? 'settings-list' : undefined}>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className={cn('settings-row-skeleton', variant === 'list' || variant === 'list-switch' ? 'settings-list-row' : 'settings-item-row')}>
          <Skeleton className="settings-skeleton-copy" />
          <Skeleton
            className={
              variant === 'list'
                ? 'settings-skeleton-chevron'
                : variant === 'control'
                  ? 'settings-skeleton-control'
                  : variant === 'switch' || variant === 'list-switch'
                    ? 'settings-skeleton-switch'
                    : 'settings-skeleton-action'
            }
          />
        </div>
      ))}
    </div>
  )
}

/** Inline status or error paragraph with the shared settings status styling and ARIA role. */
export const SettingsStatusLine = ({ error: errorInput, children }: { error?: boolean; children: ReactNode }): ReactElement => {
  const error = errorInput === undefined ? false : errorInput
  return (
    <p role={error ? 'alert' : 'status'} className={error ? 'settings-status-line is-error' : 'settings-status-line'}>
      {children}
    </p>
  )
}

/** Ghost small text action with optional danger tone and composed extra classes. */
export const SettingsTextButton = ({ danger: dangerInput, className, ...props }: Omit<ComponentProps<typeof Button>, 'type' | 'variant' | 'size'> & { danger?: boolean }): ReactElement => {
  const danger = dangerInput === undefined ? false : dangerInput
  return <Button type="button" variant="ghost" size="sm" className={cn('settings-text-action', danger && 'is-danger', className)} {...props} />
}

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
  disabled: disabledInput,
  onChange,
}: {
  id: string
  label: string
  description?: string
  descriptionId?: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}): ReactElement => {
  const disabled = disabledInput === undefined ? false : disabledInput
  return (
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
}
