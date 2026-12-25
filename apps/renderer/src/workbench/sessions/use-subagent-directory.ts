import { useQuery } from '@tanstack/react-query'
import type { SubagentDirectory, SubagentDirectoryRequest } from '@workspace/shared/resources'
import { useCallback, useEffect } from 'react'
import { useLocalView } from '../../app/local-state.ts'
import { localQueries, localQueryKey, useInactiveLocalQueryCancellation } from '../../app/query-client.ts'
import { useWorkbench } from '../workbench-state.ts'
import { subagentDirectoryKey, subagentDirectoryRevision } from './subagent-directory-state.ts'
import { useReadingVisible } from '../../hooks/reading-visibility.ts'
import { desktopClient } from '../../app/clients/sessions.ts'

const empty: SubagentDirectory = []

/** Share the addressed parent's directory without subscribing to unrelated task revisions. */
export const useSubagentDirectory = (input: SubagentDirectoryRequest, visible = true): { rows: SubagentDirectory; error: string; refresh: () => Promise<SubagentDirectory | undefined> } => {
  const reading = useReadingVisible()
  const key = useWorkbench((state): string => subagentDirectoryKey(input, state.snapshot))
  const revision = useWorkbench((state): string => subagentDirectoryRevision(input, state.snapshot))
  const models = useLocalView((state) => state.snapshot?.models)
  const modelSend = useLocalView((state) => state.snapshot?.projects.find((project) => project.id === input.projectId)?.permissions.modelSend)
  const queryKey = localQueryKey('subagents', input, key, models, modelSend)
  const active = visible && reading && !!key
  const result = useQuery(
    {
      queryKey,
      enabled: active,
      queryFn: async ({ signal }): Promise<SubagentDirectory> => {
        // Normal parent revisions coalesce into this request; only its latest facts may be published.
        while (true) {
          signal.throwIfAborted()
          const requested = subagentDirectoryRevision(input, useWorkbench.getState().snapshot)
          try {
            const rows = await desktopClient.getSubagents(input)
            signal.throwIfAborted()
            if (requested === subagentDirectoryRevision(input, useWorkbench.getState().snapshot)) return rows
          } catch (error: unknown) {
            signal.throwIfAborted()
            if (requested === subagentDirectoryRevision(input, useWorkbench.getState().snapshot)) throw error
          }
        }
      },
    },
    localQueries,
  )
  const refetch = result.refetch
  useEffect((): void => {
    if (active) void refetch({ cancelRefetch: false })
  }, [active, key, models, modelSend, revision, refetch])
  useInactiveLocalQueryCancellation(queryKey, active)
  const refresh = useCallback(async (): Promise<SubagentDirectory | undefined> => {
    if (!active) return
    const result = await refetch({ cancelRefetch: false })
    return result.isSuccess ? result.data : undefined
  }, [active, refetch])
  return {
    rows: key && !result.isError ? (result.data ?? empty) : empty,
    error: key && result.isError ? '子代理目录不可用，请核验执行版本与权限后重试。' : '',
    refresh,
  }
}
