import { useQuery } from '@tanstack/react-query'
import { localQueries } from '../app/query-client.ts'
import { useEffect, useState } from 'react'
import type { ResourceList, ResourceScope } from '@workspace/contracts'
import { useLocalView } from '../app/local-state.ts'
import { useWorkbench } from '../app/workbench-state.ts'

const empty: ResourceList = []

/** Invalidate retained resource data as soon as either local or workbench authority changes. */
export const useResourceAccess = (projectId: string | undefined): string => {
  const local = useLocalView((state): string => state.projectAccess[projectId ?? ''] ?? 'null')
  const committed = useWorkbench((state): string | undefined => state.snapshot?.projectAccess[projectId ?? ''])
  return JSON.stringify([local, committed])
}

/** Own one workspace catalog; hidden workspaces retain editors and defer catalog reads until shown. */
export const useResourceCatalog = (scope: ResourceScope, enabled: boolean): { items: ResourceList; error: string; refresh: () => void } => {
  const access = useResourceAccess(scope.projectId)
  const revision = useWorkbench((state): string => state.catalogRevisions[scope.taskId] ?? '')
  const [retry, setRetry] = useState(0)
  useEffect(() => window.harness?.onPluginsChanged((): void => setRetry((value) => value + 1)), [])
  const key = JSON.stringify([scope, access])
  const result = useQuery(
    {
      queryKey: ['resources', scope.scopeId, scope.generation, key, revision, retry],
      enabled,
      staleTime: 0,
      refetchOnMount: true,
      queryFn: async ({ signal }): Promise<ResourceList> => {
        signal.throwIfAborted()
        const items = await window.harness!.listResources(scope)
        signal.throwIfAborted()
        return items
      },
      // A normal revision keeps readable rows; a changed authority must never inherit them.
      placeholderData: (previous, query) => (query?.queryKey[3] === key ? previous : undefined),
    },
    localQueries,
  )
  useEffect((): void => {
    if (enabled) return
    const queryKey = ['resources', scope.scopeId, scope.generation, key, revision, retry]
    if (!localQueries.getQueryCache().find({ queryKey, exact: true })?.isActive()) void localQueries.cancelQueries({ queryKey, exact: true })
  }, [enabled, scope.scopeId, scope.generation, key, revision, retry])
  return { items: result.data ?? empty, error: result.isError ? '资源目录读取失败，请重试。' : '', refresh: (): void => setRetry((value): number => value + 1) }
}
