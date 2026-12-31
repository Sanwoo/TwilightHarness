'use client'

import { useEffect, useRef, type RefObject } from 'react'
import { CircleCheckIcon, InfoIcon, Loader2Icon, OctagonXIcon, TriangleAlertIcon } from 'lucide-react'
import { useTheme } from 'next-themes'
import { Toaster as Sonner, type ToasterProps } from 'sonner'

const persistentToasterId = 'persistent-toasts'

const syncToastAccessibility = (section: HTMLElement): void => {
  for (const toast of section.querySelectorAll<HTMLElement>('[data-sonner-toast]')) {
    toast.tabIndex = -1
    if (toast.dataset.visible === 'false') {
      toast.setAttribute('inert', '')
      toast.setAttribute('aria-hidden', 'true')
    } else {
      toast.removeAttribute('inert')
      toast.removeAttribute('aria-hidden')
    }
  }
}

const useAccessibleToaster = (ownsLiveRegion: boolean): RefObject<HTMLElement | null> => {
  const ref = useRef<HTMLElement>(null)
  useEffect((): (() => void) => {
    const section = ref.current
    if (!section) return (): void => {}
    const sync = (): void => {
      if (ownsLiveRegion) {
        section.removeAttribute('aria-live')
        section.removeAttribute('aria-relevant')
        section.removeAttribute('aria-atomic')
      }
      syncToastAccessibility(section)
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(section, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-visible', 'aria-live', 'aria-relevant', 'aria-atomic'] })
    return (): void => observer.disconnect()
  }, [ownsLiveRegion])
  return ref
}

const oppositePosition = (position: NonNullable<ToasterProps['position']>): NonNullable<ToasterProps['position']> => {
  const vertical = position.startsWith('bottom') ? 'top' : 'bottom'
  return `${vertical}-${position.split('-')[1]}` as NonNullable<ToasterProps['position']>
}

const Toaster = ({ theme: themeProp, position = 'bottom-right', containerAriaLabel = '通知', ...props }: ToasterProps) => {
  const { theme = 'system' } = useTheme()
  const persistentRef = useAccessibleToaster(true)
  const transientRef = useAccessibleToaster(false)
  const shared = {
    theme: (themeProp ?? theme ?? 'system') as 'system' | 'light' | 'dark',
    className: 'toaster group',
    icons: {
      success: <CircleCheckIcon className="size-4" />,
      info: <InfoIcon className="size-4" />,
      warning: <TriangleAlertIcon className="size-4" />,
      error: <OctagonXIcon className="size-4" />,
      loading: <Loader2Icon className="size-4 animate-spin" />,
    },
    style: {
      '--normal-bg': 'var(--popover)',
      '--normal-text': 'var(--popover-foreground)',
      '--normal-border': 'var(--border)',
      '--border-radius': 'var(--radius)',
    } as React.CSSProperties,
    ...props,
  }

  return (
    <>
      <Sonner {...shared} ref={persistentRef} id={persistentToasterId} position={oppositePosition(position)} visibleToasts={Number.MAX_SAFE_INTEGER} containerAriaLabel="重要通知" />
      <Sonner {...shared} ref={transientRef} position={position} containerAriaLabel={containerAriaLabel} />
    </>
  )
}

export { persistentToasterId, Toaster }
