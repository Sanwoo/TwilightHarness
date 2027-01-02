import { useEffect, useLayoutEffect, useRef, type ComponentProps, type ReactElement, type RefObject } from 'react'
import { Toaster } from '@workspace/ui/components/sonner'
import { attachPersistentToaster } from './use-app-toasts.tsx'

type ToasterProps = ComponentProps<typeof Toaster>
type ToastPosition = NonNullable<ToasterProps['position']>

const setAttribute = (element: HTMLElement, name: string, value: string): void => {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value)
}

const removeAttribute = (element: HTMLElement, name: string): void => {
  if (element.hasAttribute(name)) element.removeAttribute(name)
}

const stackHeightVariable = '--app-toast-stack-height'

const toastIsHidden = (toast: HTMLElement): boolean => toast.dataset.visible === 'false' || toast.dataset.removed === 'true' || (toast.dataset.expanded === 'false' && toast.dataset.front === 'false')

const syncToastAccessibility = (section: HTMLElement): void => {
  for (const toast of section.querySelectorAll<HTMLElement>('[data-sonner-toast]')) {
    toast.tabIndex = -1
    if (toast.querySelector('.app-toast')) {
      // AppToast owns its live semantics via role=alert/status; keep Sonner's polite section from announcing it twice.
      setAttribute(toast, 'aria-live', 'off')
      removeAttribute(toast, 'aria-atomic')
      removeAttribute(toast, 'aria-relevant')
    }
    if (toastIsHidden(toast)) {
      setAttribute(toast, 'inert', '')
      setAttribute(toast, 'aria-hidden', 'true')
    } else {
      removeAttribute(toast, 'inert')
      removeAttribute(toast, 'aria-hidden')
    }
  }
}

const syncToastStackHeight = (container: HTMLElement, section: HTMLElement): void => {
  let bottom = 0
  for (const toast of section.querySelectorAll<HTMLElement>('[data-sonner-toast]')) {
    if (toast.dataset.mounted !== 'true') continue
    const offset = Number.parseFloat(toast.style.getPropertyValue('--offset')) || 0
    bottom = Math.max(bottom, offset + toast.offsetHeight)
  }
  const height = `${Math.ceil(bottom)}px`
  if (container.style.getPropertyValue(stackHeightVariable) !== height) container.style.setProperty(stackHeightVariable, height)
}

/** Keep Sonner's rendered toasts out of keyboard order, hidden entries out of assistive technology and the expanded stack bounded to the viewport. */
const useAccessibleToaster = (): RefObject<HTMLDivElement | null> => {
  const ref = useRef<HTMLDivElement>(null)
  useEffect((): (() => void) => {
    const container = ref.current
    if (!container) return (): void => {}
    const observedToasts = new Set<HTMLElement>()
    const sync = (): void => {
      const section = container.querySelector<HTMLElement>('section')
      if (!section) return
      syncToastAccessibility(section)
      syncToastStackHeight(container, section)
      for (const toast of section.querySelectorAll<HTMLElement>('[data-sonner-toast]')) {
        if (observedToasts.has(toast)) continue
        observedToasts.add(toast)
        resizeObserver.observe(toast)
      }
      for (const toast of [...observedToasts]) {
        if (toast.isConnected) continue
        observedToasts.delete(toast)
        resizeObserver.unobserve(toast)
      }
    }
    const resizeObserver = new ResizeObserver(sync)
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-visible', 'data-expanded', 'data-front', 'data-removed', 'data-mounted', 'style', 'aria-live', 'aria-relevant', 'aria-atomic'],
    })
    window.addEventListener('resize', sync)
    return (): void => {
      observer.disconnect()
      resizeObserver.disconnect()
      window.removeEventListener('resize', sync)
    }
  }, [])
  return ref
}

type AppToasterProps = Omit<ToasterProps, 'position' | 'visibleToasts' | 'containerAriaLabel' | 'expand' | 'offset' | 'mobileOffset'> & {
  position?: ToastPosition
  containerAriaLabel?: string
}

/** Single top-right Sonner stack shared by persistent notifications and transient feedback. */
export const AppToaster = (props: AppToasterProps): ReactElement => {
  const containerRef = useAccessibleToaster()
  useLayoutEffect(() => attachPersistentToaster(), [])
  const { theme, ...rest } = props
  const position = props.position ?? 'top-right'
  const containerAriaLabel = props.containerAriaLabel ?? '通知'
  const shared: ToasterProps = { ...rest, ...(theme === undefined ? {} : { theme }) }
  return (
    <div className="contents" data-app-toaster ref={containerRef}>
      <Toaster {...shared} position={position} expand visibleToasts={Number.MAX_SAFE_INTEGER} offset={{ top: 56 }} mobileOffset={{ top: 56 }} containerAriaLabel={containerAriaLabel} />
    </div>
  )
}
