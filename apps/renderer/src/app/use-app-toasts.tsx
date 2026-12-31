/** Synchronize persistent workspace notifications with Sonner by stable id. */
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { persistentToasterId } from '@workspace/ui/components/sonner'
import { AppToastHost, type AppToastAction, type AppToastSpec } from './app-toast.tsx'

interface ToastRecord {
  display: AppToastSpec
  latest: AppToastSpec
  listeners: Set<() => void>
  dismissed: boolean
}

const records = new Map<string, ToastRecord>()
const dismissTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** Delay Sonner dismissal briefly so a same-frame state toggle can reuse the live toast instead of racing removal. */
const scheduleDismiss = (id: string): void => {
  const pending = dismissTimers.get(id)
  if (pending) clearTimeout(pending)
  dismissTimers.set(
    id,
    setTimeout((): void => {
      dismissTimers.delete(id)
      toast.dismiss(id)
    }, 200),
  )
}

const cancelScheduledDismiss = (id: string): void => {
  const pending = dismissTimers.get(id)
  if (!pending) return
  clearTimeout(pending)
  dismissTimers.delete(id)
}

const subscribeRecord = (id: string, listener: () => void): (() => void) => {
  const record = records.get(id)
  if (!record) return (): void => {}
  record.listeners.add(listener)
  return (): void => {
    record.listeners.delete(listener)
  }
}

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

const upsertSpec = (spec: AppToastSpec): boolean => {
  const record = records.get(spec.id)
  if (!record) {
    records.set(spec.id, { display: spec, latest: spec, listeners: new Set(), dismissed: false })
    return true
  }
  const changed = !sameToastSpec(record.display, spec)
  record.latest = spec
  if (!changed) return false
  record.display = spec
  for (const listener of [...record.listeners]) listener()
  return false
}

const removeSpec = (id: string): void => {
  const record = records.get(id)
  if (!record) return
  records.delete(id)
  for (const listener of [...record.listeners]) listener()
  record.listeners.clear()
}

const readDisplay = (id: string): AppToastSpec | undefined => records.get(id)?.display
const readLatest = (id: string): AppToastSpec | undefined => records.get(id)?.latest

/** Keep persistent custom toasts synchronized by stable id, emitting only new or changed notifications. */
export const useAppToasts = (toasts: readonly AppToastSpec[]): void => {
  const activeRef = useRef(new Set<string>())
  useEffect((): void => {
    const active = activeRef.current
    const current = new Set(toasts.map((item) => item.id))
    for (const id of [...active]) {
      if (current.has(id)) continue
      active.delete(id)
      removeSpec(id)
      scheduleDismiss(id)
    }
    for (const item of toasts) {
      cancelScheduledDismiss(item.id)
      const existing = records.get(item.id)
      if (existing?.dismissed) {
        existing.latest = item
        if (sameToastSpec(existing.display, item)) continue
        removeSpec(item.id)
      }
      const created = upsertSpec(item)
      active.add(item.id)
      if (!created) continue
      const record = records.get(item.id)!
      toast.custom((toastId) => <AppToastHost id={toastId as string} subscribe={subscribeRecord} readDisplay={readDisplay} readLatest={readLatest} />, {
        id: item.id,
        toasterId: persistentToasterId,
        duration: Infinity,
        dismissible: item.dismissible ?? false,
        onDismiss: (): void => {
          if (records.get(item.id) !== record) return
          record.dismissed = true
          record.latest.onDismiss?.()
        },
      })
    }
  })
  useEffect(
    () => (): void => {
      const active = activeRef.current
      for (const id of active) {
        removeSpec(id)
        scheduleDismiss(id)
      }
      active.clear()
    },
    [],
  )
}
