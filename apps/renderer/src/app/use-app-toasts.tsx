/** Synchronize persistent workspace notifications with Sonner by stable id. */
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { AppToastHost, type AppToastAction, type AppToastSpec } from './app-toast.tsx'

export const persistentToasterId = 'persistent-toasts'

let persistentToasterMounts = 0
let persistentToasterEpoch = 0
export const isPersistentToasterMounted = (): boolean => persistentToasterMounts > 0
export const currentPersistentToasterEpoch = (): number => persistentToasterEpoch
export const attachPersistentToaster = (): (() => void) => {
  persistentToasterMounts++
  persistentToasterEpoch++
  return (): void => {
    persistentToasterMounts--
  }
}

type ToastLifecycle = 'active' | 'scheduled' | 'dismissing' | 'dismissed'

interface ToastRecord {
  externalId: string
  toastId: string
  display: AppToastSpec
  latest: AppToastSpec
  listeners: Set<() => void>
  lifecycle: ToastLifecycle
  toasterEpoch: number
  dismissTimer: ReturnType<typeof setTimeout> | undefined
  cleanupTimer: ReturnType<typeof setTimeout> | undefined
}

const dismissDelayMs = 200
const cleanupDelayMs = 500
let internalToastSequence = 0
const records = new Map<string, ToastRecord>()
const activeRecords = new Map<string, ToastRecord>()
const scheduledRecords = new Map<string, ToastRecord>()
const dismissedSpecs = new Map<string, { spec: AppToastSpec; toasterEpoch: number }>()

const isStaleEpoch = (epoch: number): boolean => epoch !== 0 && epoch !== currentPersistentToasterEpoch()

const subscribeRecord = (toastId: string, listener: () => void): (() => void) => {
  const record = records.get(toastId)
  if (!record) return (): void => {}
  record.listeners.add(listener)
  return (): void => {
    record.listeners.delete(listener)
  }
}

const readDisplay = (toastId: string): AppToastSpec | undefined => records.get(toastId)?.display
const readLatest = (toastId: string): AppToastSpec | undefined => records.get(toastId)?.latest

const sameAction = (left: AppToastAction, right: AppToastAction): boolean =>
  left.label === right.label && left.variant === right.variant && left.disabled === right.disabled && left.busy === right.busy

const sameToastSpec = (left: AppToastSpec, right: AppToastSpec): boolean =>
  left.id === right.id &&
  left.role === right.role &&
  left.tone === right.tone &&
  left.title === right.title &&
  left.dismissible === right.dismissible &&
  left.message === right.message &&
  left.actions?.length === right.actions?.length &&
  (left.actions ?? []).every((action, index) => sameAction(action, right.actions![index]!))

const notifyRecord = (record: ToastRecord): void => {
  for (const listener of [...record.listeners]) listener()
}

const removeRecord = (record: ToastRecord): void => {
  if (records.get(record.toastId) === record) records.delete(record.toastId)
  if (activeRecords.get(record.externalId) === record) activeRecords.delete(record.externalId)
  if (scheduledRecords.get(record.externalId) === record) scheduledRecords.delete(record.externalId)
  if (record.dismissTimer) clearTimeout(record.dismissTimer)
  if (record.cleanupTimer) clearTimeout(record.cleanupTimer)
  record.dismissTimer = undefined
  record.cleanupTimer = undefined
  record.listeners.clear()
}

const scheduleCleanup = (record: ToastRecord): void => {
  if (record.cleanupTimer) clearTimeout(record.cleanupTimer)
  record.cleanupTimer = setTimeout((): void => {
    record.cleanupTimer = undefined
    removeRecord(record)
  }, cleanupDelayMs)
}

const handleDismiss = (record: ToastRecord): void => {
  if (record.lifecycle === 'scheduled') {
    if (record.dismissTimer) clearTimeout(record.dismissTimer)
    record.dismissTimer = undefined
    if (scheduledRecords.get(record.externalId) === record) scheduledRecords.delete(record.externalId)
    record.lifecycle = 'dismissed'
    scheduleCleanup(record)
    return
  }
  if (record.lifecycle !== 'active' || activeRecords.get(record.externalId) !== record) return
  record.lifecycle = 'dismissed'
  activeRecords.delete(record.externalId)
  dismissedSpecs.set(record.externalId, { spec: record.display, toasterEpoch: record.toasterEpoch })
  scheduleCleanup(record)
  record.latest.onDismiss?.()
}

const retireRecord = (record: ToastRecord): void => {
  if (record.lifecycle !== 'active' || activeRecords.get(record.externalId) !== record) return
  activeRecords.delete(record.externalId)
  record.lifecycle = 'scheduled'
  scheduledRecords.set(record.externalId, record)
  record.dismissTimer = setTimeout((): void => {
    record.dismissTimer = undefined
    if (record.lifecycle !== 'scheduled' || scheduledRecords.get(record.externalId) !== record) return
    scheduledRecords.delete(record.externalId)
    record.lifecycle = 'dismissing'
    toast.dismiss(record.toastId)
    scheduleCleanup(record)
  }, dismissDelayMs)
}

/**
 * Sonner keys toasts globally by id: reusing the external id while its old toast is still in the
 * exit window can retain `delete: true` and misfire the replacement's `onDismiss`. Keep the old
 * record until Sonner has finished removing it, then allocate a suffixed internal id only inside
 * that bounded window; state and actions remain mapped by the stable external id.
 */
const allocateToastId = (externalId: string): string => {
  const collision = records.get(externalId)
  if (!collision) return externalId
  if (!isPersistentToasterMounted() || isStaleEpoch(collision.toasterEpoch)) {
    removeRecord(collision)
    return externalId
  }
  internalToastSequence++
  return `${externalId}#${internalToastSequence}`
}

const reviveRecord = (record: ToastRecord, spec: AppToastSpec): boolean => {
  if (record.dismissTimer) clearTimeout(record.dismissTimer)
  record.dismissTimer = undefined
  if (scheduledRecords.get(record.externalId) === record) scheduledRecords.delete(record.externalId)
  record.lifecycle = 'active'
  activeRecords.set(record.externalId, record)
  record.latest = spec
  if (sameToastSpec(record.display, spec)) return false
  record.display = spec
  notifyRecord(record)
  return true
}

const reconcileSpec = (spec: AppToastSpec): { record: ToastRecord; changed: boolean } | null => {
  const current = activeRecords.get(spec.id)
  if (current) {
    current.latest = spec
    if (sameToastSpec(current.display, spec)) return { record: current, changed: false }
    current.display = spec
    notifyRecord(current)
    return { record: current, changed: true }
  }
  const scheduled = scheduledRecords.get(spec.id)
  if (scheduled && isPersistentToasterMounted() && !isStaleEpoch(scheduled.toasterEpoch)) {
    return { record: scheduled, changed: reviveRecord(scheduled, spec) }
  }
  if (scheduled) removeRecord(scheduled)
  const dismissed = dismissedSpecs.get(spec.id)
  if (dismissed && !isStaleEpoch(dismissed.toasterEpoch) && sameToastSpec(dismissed.spec, spec)) return null
  dismissedSpecs.delete(spec.id)
  const toastId = allocateToastId(spec.id)
  const record: ToastRecord = {
    externalId: spec.id,
    toastId,
    display: spec,
    latest: spec,
    listeners: new Set(),
    lifecycle: 'active',
    toasterEpoch: currentPersistentToasterEpoch(),
    dismissTimer: undefined,
    cleanupTimer: undefined,
  }
  records.set(toastId, record)
  activeRecords.set(spec.id, record)
  return { record, changed: true }
}

const emitToast = (record: ToastRecord, spec: AppToastSpec): void => {
  record.toasterEpoch = currentPersistentToasterEpoch()
  toast.custom((toastId) => <AppToastHost id={String(toastId)} subscribe={subscribeRecord} readDisplay={readDisplay} readLatest={readLatest} />, {
    id: record.toastId,
    toasterId: persistentToasterId,
    duration: Infinity,
    dismissible: spec.dismissible ?? false,
    onDismiss: (): void => handleDismiss(record),
  })
}

const deactivateExternal = (id: string): void => {
  const record = activeRecords.get(id)
  if (record) retireRecord(record)
  dismissedSpecs.delete(id)
}

/** Keep persistent custom toasts synchronized by stable id, emitting only new or changed notifications. */
export const useAppToasts = (toasts: readonly AppToastSpec[]): void => {
  const activeRef = useRef(new Set<string>())
  useEffect((): void => {
    const active = activeRef.current
    const current = new Set(toasts.map((item) => item.id))
    for (const id of [...active]) {
      if (current.has(id)) continue
      active.delete(id)
      deactivateExternal(id)
    }
    for (const item of toasts) {
      const result = reconcileSpec(item)
      active.add(item.id)
      if (!result || !result.changed) continue
      emitToast(result.record, item)
    }
  })
  useEffect(
    () => (): void => {
      const active = activeRef.current
      for (const id of active) deactivateExternal(id)
      active.clear()
    },
    [],
  )
}
