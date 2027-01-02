import { useContext, useState, type ReactElement } from 'react'
import { toast } from 'sonner'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { type Resource, type ResourceList, type ResourceScope, resourceKey } from '@workspace/shared/resources'
import { Button } from '@workspace/ui/components/button'
import { FileBatchesContext, HistoryRequestContext } from '../conversation/conversation-history-context.ts'
import { ResourceOpenButton } from './resource-open-button.tsx'
import { resourceFailureMessage } from './resource-state.ts'
import { useResourceAccess } from './resource-catalog.ts'
import { useWorkbench } from '../workbench-state.ts'
import { localQueryKey, useLocalQuery } from '../../app/query-client.ts'
import { useReadingVisible } from '../../hooks/reading-visibility.ts'
import { desktopClient } from '../../app/clients/resources.ts'
import { settleAsync } from '../../app/async-result.ts'

/** Opening always goes through main; copying a registered path grants no filesystem access. */
export const PresentedFileActions = ({ scope, resource, path, preview: previewInput }: { scope: ResourceScope; resource: Resource; path: string; preview?: boolean }): ReactElement => {
  const preview = previewInput === undefined ? false : previewInput
  const [busy, setBusy] = useState(false)
  const act = async (action: 'copy' | 'open'): Promise<void> => {
    setBusy(true)
    const outcome = await settleAsync(async () => {
      if (action === 'copy') await desktopClient.copyMessage({ text: path })
      else await desktopClient.openSourceFile({ ...scope, resource })
    })
    if (outcome.ok) toast.success(action === 'copy' ? '路径已复制。' : '已用系统应用打开文件。', { id: 'presented-file-action' })
    else
      toast.error(resourceFailureMessage(outcome.error, action === 'copy' ? '复制路径失败，请手动选择路径复制。' : '用系统应用打开文件失败，请检查文件位置与系统默认应用。'), {
        id: 'presented-file-action',
      })
    setBusy(false)
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {preview ? (
        <ResourceOpenButton scope={scope} resource={resource}>
          预览
        </ResourceOpenButton>
      ) : null}
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={(): void => {
          void act('copy')
        }}
      >
        复制路径
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={(): void => {
          void act('open')
        }}
      >
        用系统应用打开
      </Button>
    </div>
  )
}

const PresentedFilesError = ({ error, onRetry }: { error: string; onRetry: () => void }): ReactElement => (
  <p role="status">
    会话文件登记读取失败：{error}
    <Button size="sm" variant="ghost" onClick={onRetry}>
      重试
    </Button>
  </p>
)

/** Cards are a projection of successful declarations owned by this exact Session and Turn. */
export const PresentedFiles = ({ scope, projectId, taskId, turnId }: { scope: LocalScopeInput; projectId: string; taskId: string; turnId: string }): ReactElement | null => {
  const visible = useReadingVisible()
  const history = useContext(HistoryRequestContext)
  const turnIds = useContext(FileBatchesContext).get(turnId)
  const ownerTask = history?.taskId ?? taskId
  const conversationId = history?.conversationId
  const childId = history?.child?.id
  const childAttempt = history?.child?.attempt
  const taskVersion = history?.taskVersion
  const input = conversationId
    ? {
        scopeId: scope.scopeId,
        generation: scope.generation,
        projectId,
        conversationId,
        taskId: ownerTask,
        turnIds: turnIds ?? [turnId],
        ...(childId !== undefined && childAttempt !== undefined ? { child: { id: childId, attempt: childAttempt }, ...(taskVersion !== undefined ? { taskVersion } : {}) } : {}),
      }
    : null
  const access = useResourceAccess(projectId)
  const revision = useWorkbench((state) => (input ? (state.catalogRevisions[input.taskId] ?? '') : ''))
  const key = JSON.stringify([input, access])
  const result = useLocalQuery<{ turnId: string; files: ResourceList }[]>({
    queryKey: localQueryKey('presented-files', scope, key, revision),
    enabled: !!input && visible,
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    read: () => desktopClient.listPresentedTurns(input!),
    placeholderData: (previous, query) => (query?.queryKey[3] === key ? previous : undefined),
  })
  if (!input) return null
  if (result.isError) return <PresentedFilesError error={resourceFailureMessage(result.error, '请重试或刷新会话。')} onRetry={(): void => void result.refetch()} />
  const files = result.data?.find((group) => group.turnId === turnId)?.files
  if (!files?.length) return null
  const openingScope: ResourceScope = { ...scope, projectId, conversationId: input.conversationId, taskId }
  return (
    <div className="my-3 grid gap-2" aria-label="会话文件">
      {files.map((item): ReactElement => (
        <article key={resourceKey(item.resource)} className="rounded-lg border p-3" aria-label={`登记文件：${item.title}`}>
          <p className="text-sm font-medium">{item.title}</p>
          {item.presented?.description ? <p className="my-1 text-sm">{item.presented.description}</p> : null}
          <p className="text-muted-foreground my-2 text-xs break-all" title={item.presented?.path}>
            {item.presented?.path}
          </p>
          <PresentedFileActions scope={openingScope} resource={item.resource} path={item.presented!.path} preview />
        </article>
      ))}
    </div>
  )
}
