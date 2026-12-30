import { useQuery, type QueryKey } from '@tanstack/react-query'
import type { ChildAddress } from '@workspace/shared/tasks'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { TaskStream } from '@workspace/shared/resources'
import { useEffect, useMemo } from 'react'
import { localQueries, localQueryKey, readLocalQuery, refreshLocalQuery, useInactiveLocalQueryCancellation } from '../../app/query-client.ts'
import { useReadingVisible } from '../../hooks/reading-visibility.ts'
import { refreshWorkbench } from '../workbench-state.ts'
import { desktopClient, getDesktopBridge } from '../../app/clients/sessions.ts'

const createStreamInput = (scopeId: string, generation: string, projectId: string, taskId: string, taskVersion: number, conversationId?: string, childId?: string, childAttempt?: number) => ({
  scopeId,
  generation,
  projectId,
  taskId,
  taskVersion,
  ...(conversationId ? { conversationId } : {}),
  ...(childId !== undefined && childAttempt !== undefined ? { child: { id: childId, attempt: childAttempt } } : {}),
})

const readTaskStream = async (input: ReturnType<typeof createStreamInput>, queryKey: QueryKey, signal: AbortSignal): Promise<TaskStream> => {
  const previous = localQueries.getQueryData<TaskStream>(queryKey) ?? null
  const stream = await desktopClient.getTaskStream(input)
  signal.throwIfAborted()
  if ((stream && previous?.requestId !== stream.requestId) || (previous && (!stream || previous.committedId !== stream.committedId))) await refreshWorkbench(input)
  return stream
}

/** Share selected-task reads while retaining the committed-record-before-preview handoff. */
export const useTaskStream = ({
  scope,
  projectId,
  taskId,
  version,
  access,
  enabled,
  visible: visibleInput,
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
  visible?: boolean | undefined
  child?: ChildAddress | undefined
  conversationId?: string | undefined
}): { stream: TaskStream; failed: boolean } => {
  const visible = visibleInput === undefined ? true : visibleInput
  const childId = child?.id
  const childAttempt = child?.attempt
  const input = useMemo(
    () => createStreamInput(scope.scopeId, scope.generation, projectId, taskId, version, conversationId, childId, childAttempt),
    [scope.scopeId, scope.generation, projectId, taskId, version, childId, childAttempt, conversationId],
  )
  const queryKey = useMemo(
    () => localQueryKey('task-stream', input, projectId, taskId, version, access, childId, childAttempt, conversationId),
    [input, projectId, taskId, version, access, childId, childAttempt, conversationId],
  )
  const panelVisible = useReadingVisible()
  const active = enabled && visible && panelVisible && !!getDesktopBridge()
  const result = useQuery<TaskStream>(
    {
      queryKey,
      enabled: active,
      staleTime: 0,
      refetchOnMount: true,
      refetchInterval: (query) => (query.state.fetchStatus === 'fetching' ? false : 1500),
      queryFn: ({ signal }): Promise<TaskStream> => readLocalQuery(signal, async (): Promise<TaskStream> => readTaskStream(input, queryKey, signal)),
    },
    localQueries,
  )
  useEffect((): (() => void) | undefined => {
    if (!active) return
    return desktopClient.onTaskStream(input, (): void => {
      const query = localQueries.getQueryCache().find({ queryKey, exact: true })
      if (query) refreshLocalQuery(query)
    })
  }, [active, input, queryKey])
  useInactiveLocalQueryCancellation(queryKey, active)
  return { stream: active ? (result.data ?? null) : null, failed: active && result.isError }
}
