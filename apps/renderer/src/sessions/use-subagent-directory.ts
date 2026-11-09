import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { SubagentDirectory, SubagentDirectoryRequest } from '@workspace/contracts'
import { useWorkbench } from '../app/workbench-state.ts'
import { useLocalView } from '../app/local-state.ts'
import { localQueries } from '../app/query-client.ts'
import { subagentDirectoryKey, subagentDirectoryRevision } from './subagent-directory-state.ts'

const empty: SubagentDirectory = []

/** Share the addressed parent's directory without subscribing to unrelated task revisions. */
export const useSubagentDirectory = (input: SubagentDirectoryRequest, enabled = true): { rows: SubagentDirectory; error: string; refresh: () => void } => {
  const key = useWorkbench((state): string => subagentDirectoryKey(input, state.snapshot))
  const revision = useWorkbench((state): string => subagentDirectoryRevision(input, state.snapshot))
  const modelAccess = useLocalView((state): string => JSON.stringify([state.snapshot?.models, state.snapshot?.projects.find((project) => project.id === input.projectId)?.permissions.modelSend]))
  const queryKey = ['subagents', input.scopeId, input.generation, key, modelAccess]
  const active = enabled && !!key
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
            const rows = await window.harness!.getSubagents(input)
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
    else if (!localQueries.getQueryCache().find({ queryKey, exact: true })?.isActive()) void localQueries.cancelQueries({ queryKey, exact: true })
  }, [active, key, modelAccess, revision, refetch]) // eslint-disable-line react-hooks/exhaustive-deps
  return {
    rows: active && !result.isError ? (result.data ?? empty) : empty,
    error: active && result.isError ? '子代理目录不可用，请核验执行版本与权限后重试。' : '',
    refresh: (): void => {
      void refetch({ cancelRefetch: false })
    },
  }
}
