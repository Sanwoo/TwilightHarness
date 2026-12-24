'use client'

import type { ComponentProps, ReactElement } from 'react'
import { useLayoutEffect, useRef } from 'react'
import { Sidebar, useSidebar } from '@workspace/ui/components/sidebar'

/** Wrap the upstream sidebar with renderer-required inert handling for collapsed offcanvas panels. */
export const AccessibleSidebar = (props: ComponentProps<typeof Sidebar>): ReactElement => {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const { state, isMobile } = useSidebar()
  const collapsible = props.collapsible ?? 'offcanvas'
  useLayoutEffect((): void => {
    const node = wrapperRef.current?.querySelector<HTMLElement>('[data-slot="sidebar"]')
    if (!node) return
    const hidden = !isMobile && collapsible === 'offcanvas' && state === 'collapsed'
    if (hidden && node.contains(document.activeElement)) {
      node.closest('[data-slot="sidebar-wrapper"]')?.querySelector<HTMLElement>('[data-sidebar="trigger"]')?.focus()
    }
    node.inert = hidden
  }, [collapsible, isMobile, state])
  return (
    <div ref={wrapperRef} className="contents">
      <Sidebar {...props} />
    </div>
  )
}
