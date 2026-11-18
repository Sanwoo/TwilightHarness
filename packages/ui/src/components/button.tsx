import * as React from 'react'
import { Slot } from 'radix-ui'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '@workspace/ui/lib/utils'

const buttonVariants = cva(
  "focus-visible:border-ring focus-visible:ring-ring aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow,opacity,transform] duration-160 ease-(--ease-out) outline-none focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/90 active:bg-primary/80 motion-safe:active:scale-[0.98] disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100',
        destructive: 'bg-destructive text-destructive-foreground hover:bg-destructive/90 active:bg-destructive/80 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40',
        outline: 'bg-card hover:bg-accent hover:text-accent-foreground active:bg-pressed border shadow-(--control-shadow)',
        secondary:
          'bg-secondary text-secondary-foreground hover:bg-accent active:bg-pressed aria-pressed:bg-selection aria-pressed:text-accent-foreground aria-pressed:shadow-[inset_0_0_0_1px_var(--selection-border)] aria-pressed:hover:bg-selection-hover aria-pressed:active:bg-(--selection-border)',
        ghost:
          'hover:bg-accent hover:text-accent-foreground active:bg-pressed data-[state=open]:bg-accent data-[state=open]:text-accent-foreground aria-pressed:bg-selection aria-pressed:text-accent-foreground aria-pressed:shadow-[inset_0_0_0_1px_var(--selection-border)] aria-pressed:hover:bg-selection-hover aria-pressed:active:bg-(--selection-border)',
        link: 'text-brand underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 px-4 py-2 has-[>svg]:px-3',
        sm: 'h-8 gap-1.5 rounded-md px-3 has-[>svg]:px-2.5',
        lg: 'h-10 rounded-md px-6 has-[>svg]:px-4',
        icon: 'size-9',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : 'button'

  return <Comp data-slot="button" className={cn(buttonVariants({ variant, size, className }))} {...props} />
}

export { Button, buttonVariants }
