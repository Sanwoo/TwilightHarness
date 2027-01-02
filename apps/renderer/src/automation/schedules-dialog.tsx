import type { AutomationApiView, LocalScopeInput } from '@workspace/shared/shell'
import type { ScheduleTask } from '@workspace/shared/schedules'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@workspace/ui/components/tabs'
import { useEffect, useState, type ReactElement } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { desktopClient } from '../app/clients/automation.ts'
import { settleAsync } from '../app/async-result.ts'
import { useLocalView } from '../app/local-state.ts'
import { useDialogReturnFocus } from '../hooks/use-dialog-return-focus.ts'
import { openWorkspaceSession } from '../workbench/workspace-shell.ts'
import { useWorkbench } from '../workbench/workbench-state.ts'
import { ScheduleEventTriggersPanel } from './schedule-event-triggers-panel.tsx'
import { ScheduleHistoryPanel } from './schedule-history-panel.tsx'
import { ScheduleEditorDialog, ScheduleRemoveConfirm, SchedulesDirectoryList, SchedulesToolbar, type ScheduleEditorTarget, type ScheduleGroupView } from './schedules-dialog-parts.tsx'
import { useScheduleMutations, useSchedulesDirectory } from './schedules-dialog-state.ts'
import { errorText } from './schedule-utils.ts'

const scheduleGroupKey = (directoryTasks: ScheduleTask[] | undefined): string => {
  const seen = new Set<string>()
  return (directoryTasks ?? [])
    .flatMap((task) => {
      if (!task.groupId || seen.has(task.groupId)) return []
      seen.add(task.groupId)
      return [task.groupId]
    })
    .sort()
    .join('\u001f')
}

const useScheduleDialogLookups = (sessionId: string | undefined, projectId: string | undefined) => {
  const snapshot = useWorkbench((state) => state.snapshot)
  const local = useLocalView((state) => state.snapshot)
  const activeSessions = (snapshot?.sessions.entries ?? []).filter((entry) => !entry.archived)
  const sessions = activeSessions.filter((entry) => (!projectId || entry.projectId === projectId) && (!sessionId || entry.id === sessionId))
  const sessionsById = new Map(activeSessions.map((entry) => [entry.id, entry]))
  const projectsById = new Map((local?.projects ?? []).map((project) => [project.id, { name: project.name }]))
  const turnsById = new Map(snapshot?.control?.tasks.flatMap((row) => row.task.conversation?.turns.map((turn) => [turn.id, turn] as const) ?? []))
  return { sessions, sessionsById, projectsById, turnsById, projectsCount: local?.projects.length ?? 0, firstProjectId: local?.projects[0]?.id }
}

const useScheduleGroupDirectories = (
  scope: LocalScopeInput,
  projectId: string | undefined,
  directoryRevision: number | undefined,
  directoryTasks: ScheduleTask[] | undefined,
  revision: number,
): ReadonlyMap<string, ScheduleGroupView> => {
  const { scopeId, generation } = scope
  const groupKey = scheduleGroupKey(directoryTasks)
  const [groups, setGroups] = useState<Record<string, ScheduleGroupView>>({})
  useEffect(() => {
    if (!projectId) return
    const ids = groupKey ? groupKey.split('\u001f') : []
    let active = true
    const load = async (): Promise<void> => {
      await Promise.resolve()
      if (!active) return
      setGroups((current) => {
        if (!ids.length) return Object.keys(current).length ? {} : current
        return Object.fromEntries(
          ids.map((id) => {
            const previous = current[id]
            return [id, previous ? { ...previous, loading: true, error: '' } : { tasks: [], loading: true, error: '' }]
          }),
        )
      })
      await Promise.all(
        ids.map(async (id) => {
          const outcome = await settleAsync(() => desktopClient.getScheduleGroup({ scopeId, generation, projectId, groupId: id }))
          if (!active) return
          if (outcome.ok) {
            const groupDirectory = outcome.value
            setGroups((current) => ({
              ...current,
              [id]: { tasks: groupDirectory.tasks.filter((task) => task.groupId === id), loading: false, error: '' },
            }))
          } else {
            setGroups((current) => ({
              ...current,
              [id]: { ...(current[id] ?? { tasks: [], loading: false, error: '' }), loading: false, error: errorText(outcome.error, '读取多项目组副本失败，请重试。') },
            }))
          }
        }),
      )
    }
    void load()
    return () => {
      active = false
    }
  }, [scopeId, generation, projectId, groupKey, directoryRevision, revision])
  return new Map(Object.entries(groups))
}

/** Receipt history and execution are independent facts, read through production main/preload. */
export const SchedulesContent = ({
  scope,
  projectId: scopedProjectId,
  sessionId,
  close,
  pageMode: pageModeInput,
}: {
  scope: LocalScopeInput
  projectId?: string | undefined
  sessionId?: string | undefined
  close: () => void
  pageMode?: boolean | undefined
}): ReactElement => {
  const pageMode = pageModeInput === undefined ? false : pageModeInput
  const focus = useDialogReturnFocus()
  const [tab, setTab] = useState(pageMode ? 'active' : 'schedules')
  const [removing, setRemoving] = useState<ScheduleTask | null>(null)
  const [editor, setEditor] = useState<ScheduleEditorTarget | null>(null)
  const automationApiKey = `${scope.scopeId}:${scope.generation}`
  const [automationApiState, setAutomationApiState] = useState<{ key: string; view: AutomationApiView | null; loaded: boolean; error: boolean }>({
    key: automationApiKey,
    view: null,
    loaded: false,
    error: false,
  })
  const { revision, busy, mutate, refresh } = useScheduleMutations()
  const { directory, readError } = useSchedulesDirectory(scope, sessionId, scopedProjectId, revision)
  useEffect(() => {
    let active = true
    const load = async (): Promise<void> => {
      try {
        const loaded = await desktopClient.getAutomationApi({ scopeId: scope.scopeId, generation: scope.generation })
        if (active) setAutomationApiState({ key: automationApiKey, view: loaded, loaded: true, error: false })
      } catch {
        if (active) setAutomationApiState({ key: automationApiKey, view: null, loaded: true, error: true })
      }
    }
    void load()
    return (): void => {
      active = false
    }
  }, [automationApiKey, scope.scopeId, scope.generation])
  const automationApi = automationApiState.key === automationApiKey ? automationApiState : { view: null, loaded: false, error: false }
  const { sessions, sessionsById, projectsById, turnsById, projectsCount, firstProjectId } = useScheduleDialogLookups(sessionId, scopedProjectId)
  const pageProjectId = scopedProjectId ?? firstProjectId ?? ''
  const groups = useScheduleGroupDirectories(scope, pageProjectId, directory?.revision, directory?.tasks, revision)
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const canStopSession = !!sessionId && !!directory?.tasks.some((task) => task.status === 'active' && task.target.kind === 'session')
  const openSession = (resolvedSessionId: string): void => {
    const session = sessionsById.get(resolvedSessionId)
    if (!session) return
    openWorkspaceSession(session)
    close()
    void navigate('/', { viewTransition: pathname !== '/' })
  }
  const openTask = (task: ScheduleTask): void => {
    if (task.target.kind === 'session') openSession(task.target.sessionId)
  }
  const stopSession = (): void => {
    const session = sessions.find((entry) => entry.id === sessionId)
    if (session) void mutate(() => desktopClient.stopSessionSchedules({ ...scope, projectId: session.projectId, sessionId: session.id }), '停止会话日程失败，请刷新后重试。')
  }
  const directoryWithTasks = (status: 'active' | 'inactive'): typeof directory => (directory ? { ...directory, tasks: directory.tasks.filter((task) => task.status === status) } : null)
  const directoryList = (source: typeof directory, emptyText: string, status?: 'active' | 'inactive'): ReactElement | null =>
    !source && readError ? null : (
      <SchedulesDirectoryList
        directory={source}
        groups={groups}
        sessionsById={sessionsById}
        projectsById={projectsById}
        turnsById={turnsById}
        busy={busy}
        emptyText={emptyText}
        status={status}
        automationApiView={automationApi.view}
        automationApiLoaded={automationApi.loaded}
        automationApiError={automationApi.error}
        onOpen={openTask}
        onOpenSession={openSession}
        onRun={(task) => void mutate(() => desktopClient.runSchedule({ ...scope, projectId: task.projectId, id: task.record.id }), '运行日程失败，请刷新后重试。')}
        onPause={(task) => void mutate(() => desktopClient.pauseSchedule({ ...scope, projectId: task.projectId, id: task.record.id }), '暂停日程失败，请刷新后重试。')}
        onReconfirm={(task) =>
          void mutate(
            () =>
              desktopClient.reconfirmSchedule({
                ...scope,
                projectId: task.projectId,
                request: { id: task.record.id, expected: { record: task.record, target: task.target } },
              }),
            '重新确认日程失败，请刷新后重试。',
          )
        }
        onEdit={(task) => setEditor({ task })}
        onRemove={setRemoving}
        onGroupEdit={(source, groupTasks) => setEditor({ task: source, groupTasks })}
        onGroupRemove={(source, groupId) => void mutate(() => desktopClient.deleteScheduleGroup({ ...scope, projectId: source.projectId, groupId }), '删除日程组失败，请刷新后重试。')}
      />
    )
  const alerts = readError ? (
    <p role="alert" className="text-destructive text-sm">
      {readError}
    </p>
  ) : null
  const toolbar = (
    <SchedulesToolbar
      canCreate={sessions.length > 0 || projectsCount > 0}
      canStopSession={canStopSession}
      busy={busy}
      unreadCount={directory?.unreadCount ?? 0}
      onNew={() => setEditor('new')}
      onRefresh={refresh}
      onStopSession={stopSession}
    />
  )
  const schedulesPane = (
    <>
      {toolbar}
      {alerts}
      {directoryList(directory, '暂无日程')}
      <p className="text-muted-foreground text-xs">删除或停止日程不会撤回已受理输入；普通 Stop 保留日程。</p>
    </>
  )
  const pageTabs = (
    <Tabs value={tab} onValueChange={setTab} className="min-w-0">
      <TabsList className="w-full justify-start overflow-x-auto">
        <TabsTrigger value="active">活跃日程</TabsTrigger>
        <TabsTrigger value="paused">已暂停</TabsTrigger>
        <TabsTrigger value="triggers">事件触发器</TabsTrigger>
        <TabsTrigger value="history">收件箱</TabsTrigger>
      </TabsList>
      <TabsContent value="active" className="grid min-w-0 gap-3">
        {alerts}
        {directoryList(directoryWithTasks('active'), '暂无活跃日程', 'active')}
        <p className="text-muted-foreground text-xs">删除或停止日程不会撤回已受理输入；普通 Stop 保留日程。</p>
      </TabsContent>
      <TabsContent value="paused" className="grid min-w-0 gap-3">
        {alerts}
        {directoryList(directoryWithTasks('inactive'), '暂无已暂停或已结束的日程', 'inactive')}
        <p className="text-muted-foreground text-xs">一次性日程结束后无法恢复；周期性日程可重新确认并启用。</p>
      </TabsContent>
      <TabsContent value="triggers">
        <ScheduleEventTriggersPanel scope={scope} projectId={pageProjectId} sessions={sessions} sessionsById={sessionsById} projectsById={projectsById} onOpenSession={openSession} />
      </TabsContent>
      <TabsContent value="history">
        <ScheduleHistoryPanel scope={scope} projectId={pageProjectId} schedules={directory?.tasks ?? []} sessionsById={sessionsById} onOpenSession={openSession} />
      </TabsContent>
    </Tabs>
  )
  return (
    <>
      {removing ? (
        <ScheduleRemoveConfirm
          task={removing}
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const task = removing
            setRemoving(null)
            void mutate(() => desktopClient.deleteSchedule({ ...scope, projectId: task.projectId, id: task.record.id }), '删除日程失败，请刷新后重试。')
          }}
        />
      ) : null}
      {pageMode ? (
        <div className="grid min-w-0 gap-4">
          {toolbar}
          {pageProjectId ? pageTabs : <p className="text-muted-foreground text-sm">请先打开项目，再管理定时日程。</p>}
        </div>
      ) : !sessionId && pageProjectId ? (
        <Tabs value={tab} onValueChange={setTab} className="min-w-0">
          <TabsList>
            <TabsTrigger value="schedules">日程</TabsTrigger>
            <TabsTrigger value="history">收件箱 / 运行历史</TabsTrigger>
            <TabsTrigger value="triggers">事件触发器</TabsTrigger>
          </TabsList>
          <TabsContent value="schedules">{schedulesPane}</TabsContent>
          <TabsContent value="history">
            <ScheduleHistoryPanel scope={scope} projectId={pageProjectId} schedules={directory?.tasks ?? []} sessionsById={sessionsById} onOpenSession={openSession} />
          </TabsContent>
          <TabsContent value="triggers">
            <ScheduleEventTriggersPanel scope={scope} projectId={pageProjectId} sessions={sessions} sessionsById={sessionsById} projectsById={projectsById} onOpenSession={openSession} />
          </TabsContent>
        </Tabs>
      ) : (
        schedulesPane
      )}
      <ScheduleEditorDialog
        scope={scope}
        sessions={sessions}
        projectId={pageProjectId}
        sessionId={sessionId}
        allowNewSession={!sessionId}
        editor={editor}
        focus={focus}
        close={(): void => setEditor(null)}
        done={(): void => {
          setEditor(null)
          refresh()
        }}
      />
    </>
  )
}
