import type { ActivitySummary, JobListRequest } from '@workspace/shared/capabilities'
import type { LocalNotice } from '@workspace/shared/shell'
import { localQueries, localQueryKey, refreshLocalQuery, useLocalQuery } from '../app/query-client.ts'
import { isPageVisible, usePageVisible } from '../hooks/use-page-visible.ts'
import { desktopClient } from '../app/clients/automation.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'

interface Activity {
  summary?: ActivitySummary
  revision: number
  error: string
  loading: boolean
}
const empty: Activity = { revision: 0, error: '', loading: false }
const keyOf = (input: JobListRequest): ReturnType<typeof localQueryKey> => localQueryKey('background-activity', input, input.projectId, input.conversationId)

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
export const useBackgroundActivity = (input: JobListRequest, enabled = true): Activity & { refresh: () => void } => {
  const visible = usePageVisible()
  const queryKey = keyOf(input)
  const result = useLocalQuery({
    queryKey,
    enabled: visible && enabled,
    read: async (): Promise<Activity> => {
      const summary = await desktopClient.getActivitySummary(input)
      const previous = localQueries.getQueryData<Activity>(queryKey)
      return { summary, revision: (previous?.revision ?? 0) + 1, error: '', loading: false }
    },
  })
  return {
    ...(result.isError
      ? { ...empty, error: ipcErrorMessage(result.error, '后台活动状态读取失败，请刷新后重试。') }
      : { ...(result.data ?? empty), loading: result.isFetching || (!result.data && !result.isError) }),
    refresh: (): void => {
      const query = localQueries.getQueryCache().find({ queryKey, exact: true })
      if (visible && enabled && query) refreshLocalQuery(query)
    },
  }
}
