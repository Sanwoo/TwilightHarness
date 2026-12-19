/**
 * Module: ui/components/sidebar/shell
 * Responsibility: sidebar shell, trigger, rail and inset primitives.
 * Boundary: shared UI primitive.
 */
'use client'

import { cn } from '@workspace/ui/lib/utils'
import { PanelLeftIcon } from 'lucide-react'
import * as React from 'react'

import { Button } from '@workspace/ui/components/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@workspace/ui/components/sheet'
import { SIDEBAR_WIDTH_MOBILE, useSidebar } from './context'

function useSidebarDesktopInert(isMobile: boolean, collapsible: 'offcanvas' | 'icon' | 'none', state: 'expanded' | 'collapsed', desktopRef: React.RefObject<HTMLDivElement | null>): void {
  React.useLayoutEffect(() => {
    const node = desktopRef.current
    if (!node) return
    const hidden = !isMobile && collapsible === 'offcanvas' && state === 'collapsed'
    if (hidden && node.contains(document.activeElement)) {
      node.closest('[data-slot="sidebar-wrapper"]')?.querySelector<HTMLElement>('[data-sidebar="trigger"]')?.focus()
    }
    node.inert = hidden
  }, [isMobile, collapsible, state, desktopRef])
}

function SidebarMobile({
  side,
  openMobile,
  setOpenMobile,
  openerRef,
  children,
  ...props
}: React.ComponentProps<'div'> & {
  side: 'left' | 'right'
  openMobile: boolean
  setOpenMobile: (open: boolean) => void
  openerRef: React.RefObject<HTMLElement | null>
}): React.JSX.Element {
  return (
    <Sheet open={openMobile} onOpenChange={setOpenMobile} {...props}>
      <SheetContent
        data-sidebar="sidebar"
        data-slot="sidebar"
        data-mobile="true"
        onOpenAutoFocus={() => {
          openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const target = openerRef.current?.isConnected ? openerRef.current : document.querySelector<HTMLElement>('[data-sidebar="trigger"]')
          target?.focus()
        }}
        className="bg-sidebar text-sidebar-foreground w-(--sidebar-width) p-0 [&>button]:hidden"
        style={
          {
            '--sidebar-width': SIDEBAR_WIDTH_MOBILE,
          } as React.CSSProperties
        }
        side={side}
      >
        <SheetHeader className="sr-only">
          <SheetTitle>项目与会话</SheetTitle>
          <SheetDescription>切换项目、会话与本机设置。</SheetDescription>
        </SheetHeader>
        <div className="flex h-full w-full flex-col">{children}</div>
      </SheetContent>
    </Sheet>
  )
}

function SidebarDesktop({
  side,
  variant,
  collapsible,
  state,
  className,
  desktopRef,
  children,
  ...props
}: React.ComponentProps<'div'> & {
  side: 'left' | 'right'
  variant: 'sidebar' | 'floating' | 'inset'
  collapsible: 'offcanvas' | 'icon' | 'none'
  state: 'expanded' | 'collapsed'
  desktopRef: React.RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  return (
    <div
      className="group peer text-sidebar-foreground hidden md:block"
      data-state={state}
      data-collapsible={state === 'collapsed' ? collapsible : ''}
      data-variant={variant}
      data-side={side}
      data-slot="sidebar"
      ref={desktopRef}
    >
      {/* This is what handles the sidebar gap on desktop */}
      <div
        data-slot="sidebar-gap"
        className={cn(
          'relative w-(--sidebar-width) bg-transparent',
          'group-data-[collapsible=offcanvas]:w-0',
          'group-data-[side=right]:rotate-180',
          variant === 'floating' || variant === 'inset' ? 'group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4)))]' : 'group-data-[collapsible=icon]:w-(--sidebar-width-icon)',
        )}
      />
      <div
        data-slot="sidebar-container"
        className={cn(
          'fixed inset-y-0 z-10 hidden h-svh w-(--sidebar-width) transition-transform duration-200 ease-(--ease-out) md:flex',
          side === 'left' ? 'left-0 group-data-[collapsible=offcanvas]:-translate-x-full' : 'right-0 group-data-[collapsible=offcanvas]:translate-x-full',
          variant === 'floating' || variant === 'inset'
            ? 'p-2 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4))+2px)]'
            : 'group-data-[collapsible=icon]:w-(--sidebar-width-icon) group-data-[side=left]:border-r group-data-[side=right]:border-l',
          className,
        )}
        {...props}
      >
        <div
          data-sidebar="sidebar"
          data-slot="sidebar-inner"
          className="bg-sidebar group-data-[variant=floating]:border-sidebar-border flex h-full w-full flex-col group-data-[variant=floating]:rounded-lg group-data-[variant=floating]:border group-data-[variant=floating]:shadow-sm"
        >
          {children}
        </div>
      </div>
    </div>
  )
}

export function Sidebar({
  side = 'left',
  variant = 'sidebar',
  collapsible = 'offcanvas',
  className,
  children,
  ...props
}: React.ComponentProps<'div'> & {
  side?: 'left' | 'right'
  variant?: 'sidebar' | 'floating' | 'inset'
  collapsible?: 'offcanvas' | 'icon' | 'none'
}): React.JSX.Element {
  const { isMobile, state, openMobile, setOpenMobile } = useSidebar()
  const openerRef = React.useRef<HTMLElement | null>(null)
  const desktopRef = React.useRef<HTMLDivElement>(null)
  useSidebarDesktopInert(isMobile, collapsible, state, desktopRef)

  if (collapsible === 'none') {
    return (
      <div data-slot="sidebar" className={cn('bg-sidebar text-sidebar-foreground flex h-full w-(--sidebar-width) flex-col', className)} {...props}>
        {children}
      </div>
    )
  }

  if (isMobile) {
    return (
      <SidebarMobile side={side} openMobile={openMobile} setOpenMobile={setOpenMobile} openerRef={openerRef} {...props}>
        {children}
      </SidebarMobile>
    )
  }

  return (
    <SidebarDesktop side={side} variant={variant} collapsible={collapsible} state={state} className={className} desktopRef={desktopRef} {...props}>
      {children}
    </SidebarDesktop>
  )
}

export function SidebarTrigger({ className, onClick, ...props }: React.ComponentProps<typeof Button>): React.JSX.Element {
  const { toggleSidebar, isMobile, open, openMobile } = useSidebar()

  return (
    <Button
      data-sidebar="trigger"
      data-slot="sidebar-trigger"
      variant="ghost"
      size="icon"
      aria-expanded={isMobile ? openMobile : open}
      title="切换侧栏（⌘B / Ctrl+B）"
      className={cn('size-8', className)}
      onClick={(event) => {
        onClick?.(event)
        toggleSidebar()
      }}
      {...props}
    >
      <PanelLeftIcon />
      <span className="sr-only">切换侧栏</span>
    </Button>
  )
}

export function SidebarRail({ className, ...props }: React.ComponentProps<'button'>): React.JSX.Element {
  const { toggleSidebar } = useSidebar()

  return (
    <button
      data-sidebar="rail"
      data-slot="sidebar-rail"
      aria-label="切换侧栏"
      tabIndex={-1}
      onClick={toggleSidebar}
      title="切换侧栏"
      className={cn(
        'hover:after:bg-sidebar-border absolute inset-y-0 z-20 hidden w-4 -translate-x-1/2 transition-colors duration-160 ease-(--ease-out) group-data-[side=left]:-right-4 group-data-[side=right]:left-0 after:absolute after:inset-y-0 after:left-1/2 after:w-[2px] sm:flex',
        'in-data-[side=left]:cursor-w-resize in-data-[side=right]:cursor-e-resize',
        '[[data-side=left][data-state=collapsed]_&]:cursor-e-resize [[data-side=right][data-state=collapsed]_&]:cursor-w-resize',
        'hover:group-data-[collapsible=offcanvas]:bg-sidebar group-data-[collapsible=offcanvas]:translate-x-0 group-data-[collapsible=offcanvas]:after:left-full',
        '[[data-side=left][data-collapsible=offcanvas]_&]:-right-2',
        '[[data-side=right][data-collapsible=offcanvas]_&]:-left-2',
        className,
      )}
      {...props}
    />
  )
}

export function SidebarInset({ className, ...props }: React.ComponentProps<'main'>): React.JSX.Element {
  return (
    <main
      data-slot="sidebar-inset"
      className={cn(
        'bg-background relative flex w-full flex-1 flex-col',
        'md:peer-data-[variant=inset]:m-2 md:peer-data-[variant=inset]:ml-0 md:peer-data-[variant=inset]:rounded-xl md:peer-data-[variant=inset]:shadow-sm md:peer-data-[variant=inset]:peer-data-[state=collapsed]:ml-2',
        className,
      )}
      {...props}
    />
  )
}
