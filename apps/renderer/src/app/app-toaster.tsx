import { useEffect, useLayoutEffect, useRef, type ComponentProps, type ReactElement, type RefObject } from 'react'
import { Toaster } from '@workspace/ui/components/sonner'
import { attachPersistentToaster, persistentToasterId } from './use-app-toasts.tsx'

type ToasterProps = ComponentProps<typeof Toaster>
type ToastPosition = NonNullable<ToasterProps['position']>

const oppositePosition = (position: ToastPosition): ToastPosition => {
  const vertical = position.startsWith('bottom') ? 'top' : 'bottom'
  return `${vertical}-${position.split('-')[1]}` as ToastPosition
}

const syncToastAccessibility = (section: HTMLElement, isolateLiveRegion: boolean): void => {
  if (isolateLiveRegion) {
    section.removeAttribute('aria-live')
    section.removeAttribute('aria-relevant')
    section.removeAttribute('aria-atomic')
  }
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

/** Keep Sonner's rendered toasts out of keyboard order and hide collapsed entries from assistive technology. */
const useAccessibleToaster = (isolateLiveRegion: boolean): RefObject<HTMLDivElement | null> => {
  const ref = useRef<HTMLDivElement>(null)
  useEffect((): (() => void) => {
    const container = ref.current
    if (!container) return (): void => {}
    const sync = (): void => {
      const section = container.querySelector<HTMLElement>('section')
      if (section) syncToastAccessibility(section, isolateLiveRegion)
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-visible', 'aria-live', 'aria-relevant', 'aria-atomic'] })
    return (): void => observer.disconnect()
  }, [isolateLiveRegion])
  return ref
}

type AppToasterProps = Omit<ToasterProps, 'id' | 'position' | 'visibleToasts' | 'containerAriaLabel'> & {
  position?: ToastPosition
  containerAriaLabel?: string
}

/** Mirror the persistent notifications and transient feedback in separate Sonner stacks. */
export const AppToaster = (props: AppToasterProps): ReactElement => {
  const persistentRef = useAccessibleToaster(true)
  const transientRef = useAccessibleToaster(false)
  useLayoutEffect(() => attachPersistentToaster(), [])
  const { theme, ...rest } = props
  const position = props.position ?? 'bottom-right'
  const containerAriaLabel = props.containerAriaLabel ?? '通知'
  const shared: ToasterProps = { ...rest, ...(theme === undefined ? {} : { theme }) }
  return (
    <>
      <div className="contents" ref={persistentRef}>
        <Toaster {...shared} id={persistentToasterId} position={oppositePosition(position)} visibleToasts={Number.MAX_SAFE_INTEGER} containerAriaLabel="重要通知" />
      </div>
      <div className="contents" ref={transientRef}>
        <Toaster {...shared} position={position} containerAriaLabel={containerAriaLabel} />
      </div>
    </>
  )
}
