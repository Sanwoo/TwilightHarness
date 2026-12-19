import type { ResourceList, ResourceScope } from '@workspace/shared/resources'
import { useEffect, useState } from 'react'
import { useLocalView } from '../../app/local-state.ts'
import { localQueryKey, useLocalQuery } from '../../app/query-client.ts'
import { useWorkbench } from '../workbench-state.ts'
import { desktopClient, getDesktopBridge } from '../../app/clients/resources.ts'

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
  useEffect(() => getDesktopBridge()?.onPluginsChanged((): void => setRetry((value) => value + 1)), [])
  const key = JSON.stringify([scope, access])
  const queryKey = localQueryKey('resources', scope, key, revision, retry)
  const result = useLocalQuery({
    queryKey,
    enabled,
    read: () => desktopClient.listResources(scope),
    // A normal revision keeps readable rows; a changed authority must never inherit them.
    placeholderData: (previous, query) => (query?.queryKey[3] === key ? previous : undefined),
  })
  return { items: result.data ?? empty, error: result.isError ? '资源目录读取失败，请重试。' : '', refresh: (): void => setRetry((value): number => value + 1) }
}
