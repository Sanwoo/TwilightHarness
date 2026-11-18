import * as React from 'react'
import { cn } from '@workspace/ui/lib/utils'

function Textarea({ className, ...props }: React.ComponentProps<'textarea'>): React.JSX.Element {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'border-input placeholder:text-muted-foreground enabled:hover:not-focus-visible:not-aria-invalid:border-foreground-secondary/40 focus-visible:border-ring focus-visible:ring-ring/30 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 bg-card flex field-sizing-content min-h-16 w-full rounded-md border px-3 py-2 text-base shadow-(--control-shadow) transition-[color,background-color,border-color,box-shadow] duration-160 ease-(--ease-out) outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50 md:text-sm',
        className,
      )}
      {...props}
    />
  )
}

export { Textarea }
