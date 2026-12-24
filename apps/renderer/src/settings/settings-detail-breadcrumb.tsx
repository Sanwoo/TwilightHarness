/**
 * Module: renderer/settings/settings-detail-breadcrumb
 * Responsibility: register detail-page breadcrumb paths for the outer settings toolbar and provide a standalone fallback.
 * Boundary: presentation and registration only; detail navigation callbacks remain owned by each settings module.
 */
import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { SettingsBreadcrumb, type SettingsBreadcrumbItem } from '@workspace/ui/composites/settings-breadcrumb'

interface BreadcrumbRegistration {
  id: string
  labels: readonly string[]
  clickable: readonly boolean[]
}

interface BreadcrumbActions {
  register: (id: string, items: readonly SettingsBreadcrumbItem[]) => void
  unregister: (id: string) => void
  invoke: (id: string, index: number) => void
}

interface BreadcrumbPresentation {
  registration: BreadcrumbRegistration | null
  invoke: (id: string, index: number) => void
}

const BreadcrumbActionsContext = createContext<BreadcrumbActions | null>(null)
const BreadcrumbPresentationContext = createContext<BreadcrumbPresentation | null>(null)

const sameFlags = (left: readonly boolean[], right: readonly boolean[]): boolean => left.length === right.length && left.every((value, index) => value === right[index])
const sameLabels = (left: readonly string[], right: readonly string[]): boolean => left.length === right.length && left.every((value, index) => value === right[index])

/** Own the active detail breadcrumb while keeping the outer toolbar synchronized. */
export const SettingsBreadcrumbProvider = ({ children }: { children: ReactNode }): ReactElement => {
  const [registration, setRegistration] = useState<BreadcrumbRegistration | null>(null)
  const currentRegistration = useRef<BreadcrumbRegistration | null>(null)
  const entries = useRef(new Map<string, readonly SettingsBreadcrumbItem[]>())
  const register = useCallback((id: string, items: readonly SettingsBreadcrumbItem[]): void => {
    entries.current.set(id, items)
    const labels = items.map((item) => item.label)
    const clickable = items.map((item) => item.onClick !== undefined)
    const previous = currentRegistration.current
    if (previous && previous.id === id && sameLabels(previous.labels, labels) && sameFlags(previous.clickable, clickable)) return
    const next = { id, labels, clickable }
    currentRegistration.current = next
    setRegistration(next)
  }, [])
  const unregister = useCallback((id: string): void => {
    entries.current.delete(id)
    if (currentRegistration.current?.id !== id) return
    currentRegistration.current = null
    setRegistration(null)
  }, [])
  const invoke = useCallback((id: string, index: number): void => {
    entries.current.get(id)?.[index]?.onClick?.()
  }, [])
  const actions = useMemo<BreadcrumbActions>(() => ({ register, unregister, invoke }), [invoke, register, unregister])
  const presentation = useMemo<BreadcrumbPresentation>(() => ({ registration, invoke }), [invoke, registration])
  return (
    <BreadcrumbActionsContext.Provider value={actions}>
      <BreadcrumbPresentationContext.Provider value={presentation}>{children}</BreadcrumbPresentationContext.Provider>
    </BreadcrumbActionsContext.Provider>
  )
}

/** Render the stable outer toolbar path, falling back to the category root when no detail is registered. */
export const SettingsPageBreadcrumb = ({ categoryTitle }: { categoryTitle: string }): ReactElement => {
  const presentation = useContext(BreadcrumbPresentationContext)
  const items = useMemo<SettingsBreadcrumbItem[]>(() => {
    if (!presentation?.registration) return [{ label: '本机设置' }, { label: categoryTitle }]
    const { id, labels, clickable } = presentation.registration
    return labels.map((label, index) => ({ label, ...(clickable[index] ? { onClick: (): void => presentation.invoke(id, index) } : {}) }))
  }, [categoryTitle, presentation])
  return <SettingsBreadcrumb items={items} />
}

/** Register a detail page path in the settings shell; standalone renders keep an inline fallback breadcrumb. */
export const SettingsDetailBreadcrumb = ({ items }: { items: readonly SettingsBreadcrumbItem[] }): ReactElement | null => {
  const actions = useContext(BreadcrumbActionsContext)
  const id = useId()
  useLayoutEffect(() => {
    if (!actions) return
    actions.register(id, items)
  }, [actions, id, items])
  useLayoutEffect(
    () => (): void => {
      actions?.unregister(id)
    },
    [actions, id],
  )
  return actions ? null : <SettingsBreadcrumb items={items} />
}
