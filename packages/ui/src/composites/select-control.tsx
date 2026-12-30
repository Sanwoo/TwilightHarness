import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'

interface SelectControlOption {
  readonly value: string
  readonly label: ReactNode
  readonly disabled?: boolean
}

interface SelectControlProps extends Omit<ComponentProps<typeof Select>, 'children'> {
  id?: string | undefined
  ariaLabel?: string | undefined
  ariaInvalid?: boolean | undefined
  ariaDescribedBy?: string | undefined
  placeholder?: string | undefined
  triggerClassName?: string | undefined
  triggerSize?: 'sm' | 'default'
  contentClassName?: string | undefined
  contentPosition?: ComponentProps<typeof SelectContent>['position'] | undefined
  contentAlign?: ComponentProps<typeof SelectContent>['align'] | undefined
  contentProps?: Omit<ComponentProps<typeof SelectContent>, 'children' | 'className' | 'position' | 'align'> | undefined
  options?: readonly SelectControlOption[] | undefined
  children?: ReactNode
}

/** Shared option-driven select wrapper built from the upstream select primitive family. */
export const SelectControl = ({
  id,
  ariaLabel,
  ariaInvalid,
  ariaDescribedBy,
  placeholder,
  triggerClassName,
  triggerSize: triggerSizeInput,
  contentClassName,
  contentPosition,
  contentAlign,
  contentProps,
  options,
  children,
  ...props
}: SelectControlProps): ReactElement => {
  const triggerSize = triggerSizeInput === undefined ? 'default' : triggerSizeInput
  return (
    <Select {...props}>
      <SelectTrigger id={id} aria-label={ariaLabel} aria-invalid={ariaInvalid} aria-describedby={ariaDescribedBy} className={triggerClassName} size={triggerSize}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent className={contentClassName} position={contentPosition} align={contentAlign} {...contentProps}>
        <SelectGroup>
          {children ??
            options?.map((option) => (
              <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
                {option.label}
              </SelectItem>
            ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

export type { SelectControlOption, SelectControlProps }
