import { useEffect, useSyncExternalStore } from 'react'
import { useQuery } from '@tanstack/react-query'
import { localQueries, refreshLocalQuery } from '../app/query-client.ts'
import type { ActivitySummary, JobListRequest, LocalNotice } from '@workspace/contracts'

let hostVisible = true
let visibilityOff: (() => void) | undefined
let visibilityEpoch = 0
const visibilityListeners = new Set<() => void>()
const isPageVisible = (): boolean => hostVisible && document.visibilityState !== 'hidden'
const publishVisibility = (): void => visibilityListeners.forEach((listener) => listener())
const visibility = (notify: () => void): (() => void) => {
  if (!visibilityListeners.size) document.addEventListener('visibilitychange', publishVisibility)
  visibilityListeners.add(notify)
  if (!visibilityOff && window.harness) {
    const epoch = ++visibilityEpoch
    let updated = false
    const accept = (visible: boolean): void => {
      if (hostVisible === visible) return
      hostVisible = visible
      publishVisibility()
    }
    visibilityOff = window.harness.onWindowVisibility((visible) => {
      updated = true
      accept(visible)
    })
    void window.harness.getWindowVisible().then(
      (visible) => {
        if (epoch === visibilityEpoch && !updated) accept(visible)
      },
      () => {},
    )
  }
  return () => {
    visibilityListeners.delete(notify)
    if (!visibilityListeners.size) {
      document.removeEventListener('visibilitychange', publishVisibility)
      visibilityEpoch++
      visibilityOff?.()
      visibilityOff = undefined
    }
  }
}
export const usePageVisible = (): boolean => useSyncExternalStore(visibility, isPageVisible)
interface Activity {
  summary?: ActivitySummary
  revision: number
  error: string
}
const empty: Activity = { revision: 0, error: '' }
const keyOf = (input: JobListRequest): readonly string[] => ['background-activity', input.scopeId, input.generation, input.projectId, input.conversationId]

export const refreshBackgroundActivity = (): void => {
  if (isPageVisible())
    localQueries
      .getQueryCache()
      .findAll({ queryKey: ['background-activity'], type: 'active' })
      .forEach(refreshLocalQuery)
}
/** The application observer remains the sole owner of local IPC notifications. */
export const acceptBackgroundNotice = (notice: LocalNotice): void => {
  if ('cleared' in notice) {
    localQueries.removeQueries({ queryKey: ['background-activity'] })
    return
  }
  if (!('domain' in notice)) return
  const query = localQueries.getQueryCache().find({ queryKey: keyOf(notice), exact: true })
  if (query) refreshLocalQuery(query)
}
/** Both panels share the scoped summary and Query's in-flight request and observer lifecycle. */
export const useBackgroundActivity = (input: JobListRequest): Activity => {
  const visible = usePageVisible()
  const queryKey = keyOf(input)
  const result = useQuery(
    {
      queryKey,
      enabled: visible,
      staleTime: 0,
      refetchOnMount: true,
      queryFn: async ({ signal }): Promise<Activity> => {
        signal.throwIfAborted()
        const summary = await window.harness!.getActivitySummary(input)
        signal.throwIfAborted()
        const previous = localQueries.getQueryData<Activity>(queryKey)
        return { summary, revision: (previous?.revision ?? 0) + 1, error: '' }
      },
    },
    localQueries,
  )
  useEffect((): void => {
    if (!visible && !localQueries.getQueryCache().find({ queryKey, exact: true })?.isActive()) void localQueries.cancelQueries({ queryKey, exact: true })
  }, [visible, input.scopeId, input.generation, input.projectId, input.conversationId]) // eslint-disable-line react-hooks/exhaustive-deps
  return result.isError ? { ...empty, error: '后台活动状态读取失败。' } : (result.data ?? empty)
}
