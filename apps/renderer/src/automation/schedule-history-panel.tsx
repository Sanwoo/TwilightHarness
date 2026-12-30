import type { LocalScopeInput } from '@workspace/shared/shell'
import { DEFAULT_SCHEDULE_WORKTREE_CLEANUP_DAYS, type ScheduleEventTrigger, type ScheduleHistoryRecord, type ScheduleHistoryUpdateRequest, type ScheduleTask } from '@workspace/shared/schedules'
import type { SessionEntry } from '@workspace/shared/sessions'
import { Badge } from '@workspace/ui/components/badge'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { desktopClient } from '../app/clients/automation.ts'
import { settleAsync } from '../app/async-result.ts'
import { ScheduleCommandOutput } from './schedule-command-output.tsx'
import { errorText, runSources, runStatuses, timeText } from './schedule-utils.ts'

const historyPageSize = 30

type ArchivedMode = 'active' | 'archived'
type UnreadMode = 'all' | 'unread' | 'read'
type StatusMode = 'all' | 'launched' | 'failed' | 'skipped'

interface HistoryState {
  records: ScheduleHistoryRecord[]
  nextCursor?: string | undefined
  unreadCount: number
  queryKey: string
  loadedKey: string
  loadingMore: boolean
  error: string
  errorKey: string
}

/** Paginated schedule run inbox independent of the schedule directory polling loop. */
export const ScheduleHistoryPanel = ({
  scope,
  projectId,
  schedules,
  sessionsById,
  onOpenSession,
}: {
  scope: LocalScopeInput
  projectId: string
  schedules: ScheduleTask[]
  sessionsById: ReadonlyMap<string, SessionEntry>
  onOpenSession: (sessionId: string) => void
}): ReactElement => {
  const { scopeId, generation } = scope
  const [archivedMode, setArchivedMode] = useState<ArchivedMode>('active')
  const [unreadMode, setUnreadMode] = useState<UnreadMode>('all')
  const [statusMode, setStatusMode] = useState<StatusMode>('all')
  const [scheduleFilter, setScheduleFilter] = useState('all')
  const [eventTriggerFilter, setEventTriggerFilter] = useState('all')
  const [eventTriggers, setEventTriggers] = useState<ScheduleEventTrigger[]>([])
  const [revision, setRevision] = useState(0)
  const [history, setHistory] = useState<HistoryState>({
    records: [],
    unreadCount: 0,
    queryKey: '',
    loadedKey: '',
    loadingMore: false,
    error: '',
    errorKey: '',
  })
  const [busyRunId, setBusyRunId] = useState('')
  const [bulkBusy, setBulkBusy] = useState(false)
  const [actionError, setActionError] = useState<{ message: string; queryKey: string } | null>(null)
  const requestGeneration = useRef(0)
  const archived = archivedMode === 'archived'
  const unreadFilter = unreadMode === 'all' ? undefined : unreadMode === 'unread'
  const statusFilter = statusMode === 'all' ? undefined : statusMode
  const scheduleId = scheduleFilter === 'all' ? undefined : scheduleFilter
  const eventTriggerId = eventTriggerFilter === 'all' ? undefined : eventTriggerFilter
  const queryKey = JSON.stringify([scopeId, generation, projectId, archived, unreadFilter, statusFilter, scheduleId, eventTriggerId])
  const requestKey = JSON.stringify([queryKey, revision])
  const loading = history.loadedKey !== requestKey
  // Filter changes hide the previous filter's records immediately; refreshes keep them while updating.
  const currentQuery = history.queryKey === queryKey
  const records = currentQuery ? history.records : []
  const unreadCount = currentQuery ? history.unreadCount : 0
  const historyError = history.errorKey === requestKey ? history.error : ''
  const visibleActionError = actionError?.queryKey === queryKey ? actionError.message : ''
  const refreshing = loading && records.length > 0

  useEffect(() => {
    let active = true
    const loadTriggers = async (): Promise<void> => {
      try {
        const directory = await desktopClient.getScheduleEventTriggers({ scopeId, generation, projectId })
        if (active) setEventTriggers(directory.eventTriggers)
      } catch {
        if (active) setEventTriggers([])
      }
    }
    void loadTriggers()
    return () => {
      active = false
    }
  }, [scopeId, generation, projectId])

  useEffect(() => {
    const generationId = ++requestGeneration.current
    let active = true
    void desktopClient
      .listScheduleRuns({
        scopeId,
        generation,
        projectId,
        archived,
        ...(unreadFilter !== undefined ? { unread: unreadFilter } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(scheduleId ? { scheduleId } : {}),
        ...(eventTriggerId ? { eventTriggerId } : {}),
        limit: historyPageSize,
      })
      .then((page): void => {
        if (!active || requestGeneration.current !== generationId) return
        setHistory({
          records: page.records,
          nextCursor: page.nextCursor,
          unreadCount: page.unreadCount,
          queryKey,
          loadedKey: requestKey,
          loadingMore: false,
          error: '',
          errorKey: '',
        })
      })
      .catch((error: unknown): void => {
        if (!active || requestGeneration.current !== generationId) return
        setHistory((current) => ({ ...current, loadedKey: requestKey, loadingMore: false, error: errorText(error), errorKey: requestKey }))
      })
    return () => {
      active = false
      requestGeneration.current += 1
    }
  }, [scopeId, generation, projectId, archived, unreadFilter, statusFilter, scheduleId, eventTriggerId, revision, queryKey, requestKey])

  const clearHistoryFeedback = (): void => {
    setHistory((current) => (current.error || current.errorKey || current.loadingMore ? { ...current, loadingMore: false, error: '', errorKey: '' } : current))
  }
  const changeFilter = (apply: () => void): void => {
    clearHistoryFeedback()
    setActionError(null)
    apply()
  }
  const refresh = (): void => {
    clearHistoryFeedback()
    setRevision((saved) => saved + 1)
  }
  const matchesCurrentFilters = (record: ScheduleHistoryRecord): boolean => {
    const archivedMatches = archived ? record.archivedAt !== undefined : record.archivedAt === undefined
    const unreadMatches = unreadFilter === undefined ? true : unreadFilter ? record.readAt === undefined : record.readAt !== undefined
    const statusMatches = statusFilter === undefined || record.status === statusFilter
    return archivedMatches && unreadMatches && statusMatches
  }
  const replaceRecord = (updated: ScheduleHistoryRecord, sourceQueryKey: string): void => {
    setHistory((current) => {
      if (current.queryKey !== sourceQueryKey) return current
      const previous = current.records.find((record) => record.runId === updated.runId)
      const archivedBefore = previous ? (archived ? previous.archivedAt !== undefined : previous.archivedAt === undefined) : false
      const archivedAfter = archived ? updated.archivedAt !== undefined : updated.archivedAt === undefined
      const unreadDelta = (archivedAfter && updated.readAt === undefined ? 1 : 0) - (archivedBefore && previous?.readAt === undefined ? 1 : 0)
      const afterMatches = matchesCurrentFilters(updated)
      return {
        ...current,
        unreadCount: Math.max(0, current.unreadCount + unreadDelta),
        records: afterMatches
          ? previous
            ? current.records.map((record) => (record.runId === updated.runId ? updated : record))
            : current.records
          : current.records.filter((record) => record.runId !== updated.runId),
      }
    })
  }
  const updateRecord = async (record: ScheduleHistoryRecord, action: ScheduleHistoryUpdateRequest['action']): Promise<void> => {
    setBusyRunId(record.runId)
    setActionError(null)
    const sourceQueryKey = queryKey
    const outcome = await settleAsync(() => desktopClient.updateScheduleRun({ scopeId, generation, projectId, runId: record.runId, action }))
    if (outcome.ok) replaceRecord(outcome.value, sourceQueryKey)
    else setActionError({ message: errorText(outcome.error), queryKey: sourceQueryKey })
    setBusyRunId('')
  }
  const markAllRead = async (): Promise<void> => {
    setBulkBusy(true)
    setActionError(null)
    const sourceQueryKey = queryKey
    const outcome = await settleAsync(() =>
      desktopClient.markAllScheduleRunsRead({
        scopeId,
        generation,
        projectId,
        ...(scheduleId ? { scheduleId } : {}),
        ...(eventTriggerId ? { eventTriggerId } : {}),
      }),
    )
    if (outcome.ok) refresh()
    else setActionError({ message: errorText(outcome.error), queryKey: sourceQueryKey })
    setBulkBusy(false)
  }
  const loadMore = async (): Promise<void> => {
    const cursor = history.nextCursor
    if (!cursor || history.loadingMore || loading) return
    const generationId = requestGeneration.current
    const capturedKey = requestKey
    setHistory((current) => ({ ...current, loadingMore: true, error: '', errorKey: '' }))
    const outcome = await settleAsync(() =>
      desktopClient.listScheduleRuns({
        scopeId,
        generation,
        projectId,
        archived,
        ...(unreadFilter !== undefined ? { unread: unreadFilter } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(scheduleId ? { scheduleId } : {}),
        ...(eventTriggerId ? { eventTriggerId } : {}),
        cursor,
        limit: historyPageSize,
      }),
    )
    if (requestGeneration.current !== generationId) return
    if (outcome.ok) {
      const page = outcome.value
      setHistory((current) => {
        if (requestGeneration.current !== generationId || current.loadedKey !== capturedKey) return current
        const seen = new Set(current.records.map((record) => record.runId))
        return {
          ...current,
          records: [...current.records, ...page.records.filter((record) => !seen.has(record.runId))],
          nextCursor: page.nextCursor,
          unreadCount: page.unreadCount,
          loadingMore: false,
        }
      })
    } else {
      setHistory((current) => (current.loadedKey !== capturedKey ? current : { ...current, loadingMore: false, error: errorText(outcome.error), errorKey: capturedKey }))
    }
  }
  const cleanupWorktree = async (record: ScheduleHistoryRecord): Promise<void> => {
    setBusyRunId(record.runId)
    setActionError(null)
    const sourceQueryKey = queryKey
    const outcome = await settleAsync(() =>
      desktopClient.cleanupScheduleWorktree({
        scopeId,
        generation,
        projectId: record.projectId,
        runId: record.runId,
        ...(record.taskId ? { taskId: record.taskId } : {}),
      }),
    )
    if (!outcome.ok) setActionError({ message: errorText(outcome.error), queryKey: sourceQueryKey })
    else if (!outcome.value) setActionError({ message: '工作区清理未完成，请查看受阻原因。', queryKey: sourceQueryKey })
    refresh()
    setBusyRunId('')
  }
  return (
    <div className="grid min-w-0 gap-3" aria-busy={loading}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-medium">收件箱 / 运行历史</h3>
          {currentQuery ? <Badge variant="secondary">未读 {unreadCount}</Badge> : loading ? <Skeleton className="h-5 w-16 rounded-full" aria-hidden="true" /> : null}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Field className="gap-1">
            <FieldLabel htmlFor="schedule-history-archived">归档筛选</FieldLabel>
            <SelectControl
              id="schedule-history-archived"
              triggerClassName="w-28"
              value={archivedMode}
              onValueChange={(value): void => changeFilter(() => setArchivedMode(value === 'archived' ? 'archived' : 'active'))}
              options={[
                { value: 'active', label: '未归档' },
                { value: 'archived', label: '已归档' },
              ]}
            />
          </Field>
          <Field className="gap-1">
            <FieldLabel htmlFor="schedule-history-unread">未读筛选</FieldLabel>
            <SelectControl
              id="schedule-history-unread"
              triggerClassName="w-28"
              value={unreadMode}
              onValueChange={(value): void => changeFilter(() => setUnreadMode(value === 'unread' ? 'unread' : value === 'read' ? 'read' : 'all'))}
              options={[
                { value: 'all', label: '全部' },
                { value: 'unread', label: '仅未读' },
                { value: 'read', label: '仅已读' },
              ]}
            />
          </Field>
          <Field className="gap-1">
            <FieldLabel htmlFor="schedule-history-status">状态筛选</FieldLabel>
            <SelectControl
              id="schedule-history-status"
              triggerClassName="w-28"
              value={statusMode}
              onValueChange={(value): void => changeFilter(() => setStatusMode(value === 'launched' ? 'launched' : value === 'failed' ? 'failed' : value === 'skipped' ? 'skipped' : 'all'))}
              options={[
                { value: 'all', label: '全部' },
                { value: 'launched', label: '已启动' },
                { value: 'failed', label: '失败' },
                { value: 'skipped', label: '已跳过' },
              ]}
            />
          </Field>
          <Field className="gap-1">
            <FieldLabel htmlFor="schedule-history-schedule">日程筛选</FieldLabel>
            <SelectControl
              id="schedule-history-schedule"
              triggerClassName="w-40"
              value={scheduleFilter}
              onValueChange={(value): void => changeFilter(() => setScheduleFilter(value))}
              options={[{ value: 'all', label: '全部日程' }, ...schedules.map((task) => ({ value: task.record.id, label: task.record.title }))]}
            />
          </Field>
          <Field className="gap-1">
            <FieldLabel htmlFor="schedule-history-trigger">事件触发器筛选</FieldLabel>
            <SelectControl
              id="schedule-history-trigger"
              triggerClassName="w-40"
              value={eventTriggerFilter}
              onValueChange={(value): void => changeFilter(() => setEventTriggerFilter(value))}
              options={[{ value: 'all', label: '全部触发器' }, ...eventTriggers.map((trigger) => ({ value: trigger.id, label: trigger.title }))]}
            />
          </Field>
          <Button
            size="sm"
            variant="outline"
            disabled={bulkBusy || loading || unreadCount === 0 || archived || unreadMode === 'read' || statusFilter !== undefined}
            title="标记当前项目及所选日程/触发器范围内的全部未读记录（包含已归档记录）"
            onClick={() => void markAllRead()}
          >
            全部已读
          </Button>
          <Button size="sm" variant="outline" onClick={refresh}>
            刷新历史
          </Button>
        </div>
      </div>
      <p className="text-muted-foreground text-xs">“全部已读”作用于当前项目及所选日程/触发器范围内的全部未读记录（包含已归档记录）；已归档视图、仅已读或状态筛选下已禁用，避免误清隐藏未读。</p>
      {visibleActionError ? (
        <p role="alert" className="text-destructive text-sm">
          {visibleActionError}
        </p>
      ) : null}
      {historyError ? (
        <div role="alert" className="text-destructive flex flex-wrap items-center gap-2 text-sm">
          <span>{historyError}</span>
          <Button size="sm" variant="outline" onClick={refresh}>
            重试
          </Button>
        </div>
      ) : null}
      {refreshing ? (
        <p role="status" aria-busy="true" className="text-muted-foreground text-xs">
          正在刷新运行历史…
        </p>
      ) : null}
      {loading && !records.length ? (
        <div role="status" aria-label="正在读取运行历史…" aria-busy="true" className="flex flex-col gap-3">
          {[0, 1].map((index) => (
            <div key={index} className="grid min-w-0 gap-2 rounded-xl border p-3" aria-hidden="true">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Skeleton className="h-4 w-48" />
                <Skeleton className="h-5 w-12 rounded-full" />
              </div>
              <Skeleton className="h-4 w-2/3" />
              <div className="flex gap-2">
                <Skeleton className="h-8 w-20 rounded-md" />
                <Skeleton className="h-8 w-16 rounded-md" />
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {!loading && !historyError && !records.length ? <p className="text-muted-foreground text-sm">暂无运行历史</p> : null}
      {records.map((record) => {
        const sessionRef = record.sessionId ?? record.taskId
        const session = sessionRef ? sessionsById.get(sessionRef) : undefined
        const busy = busyRunId === record.runId || bulkBusy
        const settled = record.finishedAt !== undefined
        const unreadAction = record.readAt === undefined ? '标为已读' : '标为未读'
        const archiveAction = record.archivedAt === undefined ? '归档' : '取消归档'
        return (
          <article key={record.runId} data-schedule-run-id={record.runId} className="grid min-w-0 gap-2 rounded-xl border p-3 text-sm wrap-anywhere">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p>
                <span className="text-muted-foreground">
                  [{runSources[record.source]} · {runStatuses[record.status] ?? record.status}]
                </span>{' '}
                <span className="font-medium">{record.title}</span>
              </p>
              <div className="flex flex-wrap items-center gap-1">
                {record.readAt === undefined ? <Badge variant="secondary">未读</Badge> : null}
                {record.archivedAt !== undefined ? <Badge variant="outline">已归档</Badge> : null}
              </div>
            </div>
            <p className="text-muted-foreground text-xs">
              开始 {timeText(record.startedAt)}
              {record.finishedAt ? ` · 结束 ${timeText(record.finishedAt)}` : ''}
              {record.occurrenceAt ? ` · 计划 ${timeText(record.occurrenceAt)}` : ''}
            </p>
            {record.reason ? <p>原因：{record.reason}</p> : null}
            {record.detail ? <p className="text-muted-foreground break-words whitespace-pre-wrap">{record.detail}</p> : null}
            {record.command ? <ScheduleCommandOutput executionKind={record.executionKind ?? 'command'} command={record.command} /> : null}
            {record.worktree ? (
              <div className="grid gap-1 text-xs">
                <p className="text-muted-foreground">
                  工作区：{record.worktree.path ?? record.worktree.repositoryRoot ?? record.worktree.branch ?? '已记录'} · 清理{' '}
                  {record.worktree.cleanupAfterDays ?? DEFAULT_SCHEDULE_WORKTREE_CLEANUP_DAYS} 天
                </p>
                {record.worktreeCleanupState === 'removed' ? <p>工作区已清理{record.worktreeCleanupCheckedAt ? ` · ${timeText(record.worktreeCleanupCheckedAt)}` : ''}</p> : null}
                {record.worktreeCleanupState === 'blocked' ? <p className="text-destructive">工作区清理受阻：{record.worktreeCleanupReason ?? '请稍后重试'}</p> : null}
                {settled && record.worktreeCleanupState !== 'removed' ? (
                  <div>
                    <Button size="sm" variant="outline" disabled={busy} title="将触发系统确认" aria-label={`清理工作区 ${record.title}`} onClick={() => void cleanupWorktree(record)}>
                      清理工作区
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {record.command ? null : sessionRef ? (
                session ? (
                  <Button size="sm" variant="link" className="h-auto px-0 py-1" onClick={() => onOpenSession(sessionRef)}>
                    打开结果会话 · {session.title}
                  </Button>
                ) : (
                  <Button size="sm" variant="link" className="h-auto px-0 py-1" disabled aria-label={`结果会话不可用 ${record.title}`}>
                    结果会话不可用
                  </Button>
                )
              ) : null}
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                aria-label={`${unreadAction} ${record.title}`}
                onClick={() => void updateRecord(record, record.readAt === undefined ? 'read' : 'unread')}
              >
                {unreadAction}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                aria-label={`${archiveAction} ${record.title}`}
                onClick={() => void updateRecord(record, record.archivedAt === undefined ? 'archive' : 'unarchive')}
              >
                {archiveAction}
              </Button>
            </div>
          </article>
        )
      })}
      {history.nextCursor && !loading && !historyError && history.loadedKey === requestKey ? (
        <Button size="sm" variant="outline" className="w-fit" disabled={history.loadingMore} onClick={() => void loadMore()}>
          {history.loadingMore ? '加载中…' : '加载更多'}
        </Button>
      ) : null}
      <p className="text-muted-foreground text-xs">新运行记录默认进入未读收件箱；归档不会删除记录，清理工作区由主进程确认后执行。</p>
    </div>
  )
}
