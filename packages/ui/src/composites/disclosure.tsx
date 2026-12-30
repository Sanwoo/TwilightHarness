import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { cn } from '@workspace/ui/lib/utils'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@workspace/ui/components/collapsible'

interface DisclosureProps extends Omit<ComponentProps<typeof Collapsible>, 'children'> {
  summary: ReactNode
  children: ReactNode
  triggerClassName?: string | undefined
  contentClassName?: string | undefined
  chevron?: 'trailing' | 'leading' | 'none'
  forceMount?: boolean
}

/** Shared disclosure built on the upstream Collapsible with consistent trigger and state semantics. */
export const Disclosure = ({ summary, children, triggerClassName, contentClassName, chevron: chevronInput, forceMount: forceMountInput, className, ...props }: DisclosureProps): ReactElement => {
  const chevron = chevronInput === undefined ? 'trailing' : chevronInput
  const forceMount = forceMountInput === undefined ? false : forceMountInput
  return (
    <Collapsible data-disclosure className={className} {...props}>
      <CollapsibleTrigger className={cn('disclosure-trigger group/disclosure', triggerClassName)}>
        {chevron === 'leading' ? <ChevronRight aria-hidden="true" className="disclosure-chevron group-data-[state=open]/disclosure:rotate-90" /> : null}
        {summary}
        {chevron === 'trailing' ? <ChevronDown aria-hidden="true" className="disclosure-chevron group-data-[state=open]/disclosure:rotate-180" /> : null}
      </CollapsibleTrigger>
      <CollapsibleContent forceMount={forceMount || undefined} className={cn('disclosure-content data-[state=closed]:hidden', contentClassName)}>
        {children}
      </CollapsibleContent>
    </Collapsible>
  )
}
