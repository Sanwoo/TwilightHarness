import { useQuery } from '@tanstack/react-query'
import type { ChildAddress, LocalScopeInput, TaskStream } from '@workspace/shared'
import { useEffect, useMemo } from 'react'
import { localQueries, localQueryKey, readLocalQuery, refreshLocalQuery, useInactiveLocalQueryCancellation } from '../../app/query-client.ts'
import { useReadingVisible } from '../../hooks/reading-visibility.ts'
import { refreshWorkbench } from '../workbench-state.ts'

/** Share selected-task reads while retaining the committed-record-before-preview handoff. */
export const useTaskStream = ({
  scope,
  projectId,
  taskId,
  version,
  access,
  enabled,
  visible = true,
  child,
  conversationId,
}: {
  scope: LocalScopeInput
  projectId: string
  taskId: string
  version: number
  access: string
  /** Whether this task is eligible for stream reads; main still validates authority. */
  enabled: boolean
  /** Suspend retained panels independently of their eligibility. */
  visible?: boolean
  child?: ChildAddress
  conversationId?: string
}): { stream: TaskStream; failed: boolean } => {
  const childId = child?.id
  const childAttempt = child?.attempt
  const input = useMemo(
    () => ({
      scopeId: scope.scopeId,
      generation: scope.generation,
      projectId,
      taskId,
      taskVersion: version,
      ...(conversationId ? { conversationId } : {}),
      ...(childId !== undefined && childAttempt !== undefined ? { child: { id: childId, attempt: childAttempt } } : {}),
    }),
    [scope.scopeId, scope.generation, projectId, taskId, version, childId, childAttempt, conversationId],
  )
  const queryKey = useMemo(
    () => localQueryKey('task-stream', input, projectId, taskId, version, access, childId, childAttempt, conversationId),
    [input, projectId, taskId, version, access, childId, childAttempt, conversationId],
  )
  const panelVisible = useReadingVisible()
  const active = enabled && visible && panelVisible && !!window.harness
  const result = useQuery<TaskStream>(
    {
      queryKey,
      enabled: active,
      staleTime: 0,
      refetchOnMount: true,
      refetchInterval: (query) => (query.state.fetchStatus === 'fetching' ? false : 1500),
      queryFn: ({ signal }): Promise<TaskStream> =>
        readLocalQuery(signal, async (): Promise<TaskStream> => {
          const previous = localQueries.getQueryData<TaskStream>(queryKey) ?? null
          const stream = await window.harness!.getTaskStream(input)
          signal.throwIfAborted()
          if ((stream && previous?.requestId !== stream.requestId) || (previous && (!stream || previous.committedId !== stream.committedId))) await refreshWorkbench(input)
          return stream
        }),
    },
    localQueries,
  )
  useEffect((): (() => void) | undefined => {
    if (!active) return
    return window.harness!.onTaskStream(input, (): void => {
      const query = localQueries.getQueryCache().find({ queryKey, exact: true })
      if (query) refreshLocalQuery(query)
    })
  }, [active, input, queryKey])
  useInactiveLocalQueryCancellation(queryKey, active)
  return { stream: active ? (result.data ?? null) : null, failed: active && result.isError }
}
