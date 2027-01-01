/** Toolbar, schedule cards, directory list and editor dialog for the schedules view. */
import type { AutomationApiView, LocalScopeInput } from '@workspace/shared/shell'
import type { ScheduleDirectory, ScheduleTask } from '@workspace/shared/schedules'
import { isRecurringScheduleRecord } from '@workspace/shared/schedules'
import type { SessionEntry } from '@workspace/shared/sessions'
import { Badge } from '@workspace/ui/components/badge'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog'
import type { ReactElement } from 'react'
import { PlainCodeBlock } from '../workbench/markdown/code-block-view.tsx'
import type { useDialogReturnFocus } from '../hooks/use-dialog-return-focus.ts'
import { useLocalView } from '../app/local-state.ts'
import { ConfirmAction } from '../app/confirm-action.tsx'
import { ScheduleListSkeleton } from './schedule-skeleton.tsx'
import { ScheduleDeliveries } from './schedule-deliveries.tsx'
import { ScheduleEditor } from './schedule-editor.tsx'
import { ScheduleRuns } from './schedule-runs.tsx'
import { ScheduleTriggerSection } from './schedule-trigger.tsx'
import { commandPermissionLabels, executionPolicyLabel, kinds, modelSelectionLabel, targetLabels, timeText, worktreeText } from './schedule-utils.ts'

type ScheduleDirectoryRow = { kind: 'task'; task: ScheduleTask } | { kind: 'group'; groupId: string; tasks: ScheduleTask[] }

export interface ScheduleGroupView {
  tasks: ScheduleTask[]
  loading: boolean
  error: string
}

export type ScheduleEditorTarget = 'new' | { task: ScheduleTask; groupTasks?: ScheduleTask[] | undefined }

const summaryText = (record: ScheduleTask['record']): string => {
  const zone = 'timeZone' in record ? ` · ${record.timeZone}` : ''
  const rule =
    record.kind === 'every'
      ? ` · ${record.everySeconds} 秒`
      : record.kind === 'cron' || record.kind === 'rrule'
        ? ` · ${record.expression}`
        : record.kind === 'weekly'
          ? ` · 周 ${record.weekdays.join('、')}`
          : ''
  return `${kinds[record.kind]}${zone}${rule}`
}

/** Create, refresh and session-stop actions for the schedule directory. */
export const SchedulesToolbar = ({
  canCreate,
  canStopSession,
  busy,
  unreadCount: unreadCountInput,
  onNew,
  onRefresh,
  onStopSession,
}: {
  canCreate: boolean
  canStopSession: boolean
  busy: boolean
  unreadCount?: number | undefined
  onNew: () => void
  onRefresh: () => void
  onStopSession: () => void
}): ReactElement => {
  const unreadCount = unreadCountInput === undefined ? 0 : unreadCountInput
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" disabled={!canCreate} onClick={onNew}>
        新建日程
      </Button>
      {unreadCount > 0 ? (
        <Badge variant="secondary" aria-label={`未读 ${unreadCount}`}>
          未读 {unreadCount}
        </Badge>
      ) : null}
      <Button variant="outline" size="sm" onClick={onRefresh}>
        刷新日程
      </Button>
      {canStopSession ? (
        <Button variant="outline" size="sm" disabled={busy} onClick={onStopSession}>
          停止会话日程
        </Button>
      ) : null}
    </div>
  )
}

/** One schedule task with target metadata, actions, recent runs and lazily mounted delivery history. */
const ScheduleTaskCard = ({
  task,
  session,
  sessionsById,
  projectsById,
  turns,
  busy,
  automationApiView,
  automationApiLoaded,
  automationApiError,
  onOpen,
  onOpenSession,
  onRun,
  onPause,
  onReconfirm,
  onEdit,
  onRemove,
  grouped: groupedInput,
}: {
  task: ScheduleTask
  session?: SessionEntry | undefined
  sessionsById: ReadonlyMap<string, SessionEntry>
  projectsById: ReadonlyMap<string, { name: string }>
  turns: ReadonlyMap<string, { status: string }>
  busy: boolean
  automationApiView: AutomationApiView | null
  automationApiLoaded: boolean
  automationApiError: boolean
  onOpen: () => void
  onOpenSession: (sessionId: string) => void
  onRun: () => void
  onPause: () => void
  onReconfirm: () => void
  onEdit?: (() => void) | undefined
  onRemove?: (() => void) | undefined
  grouped?: boolean | undefined
}): ReactElement => {
  const models = useLocalView((state) => state.snapshot?.models)
  const grouped = groupedInput === undefined ? false : groupedInput
  const target = task.target
  const inactivated = task.status === 'inactive'
  const recurring = isRecurringScheduleRecord(task.record)
  const pending = !!task.pendingLaunch
  const nowIso = new Date().toISOString()
  const expired = task.policy?.expiresAt !== undefined && task.policy.expiresAt <= nowIso
  const maxRunsReached = task.policy?.maxRuns !== undefined && (task.completedRuns ?? 0) >= task.policy.maxRuns
  const reconfirmBlocked = recurring && inactivated && (expired || maxRunsReached)
  const sessionTargetId = target.kind === 'session' ? target.sessionId : undefined
  const policyParts: string[] = []
  if (task.policy) {
    if (task.policy.jitterSeconds !== undefined) policyParts.push(`随机延迟 ${task.policy.jitterSeconds} 秒`)
    if (task.policy.expiresAt) policyParts.push(`过期 ${timeText(task.policy.expiresAt)}`)
    if (task.policy.maxRuns !== undefined) policyParts.push(`最大自动执行 ${task.policy.maxRuns} 次（已完成 ${task.completedRuns ?? 0} 次）`)
    else if ((task.completedRuns ?? 0) > 0) policyParts.push(`已完成自动执行 ${task.completedRuns} 次`)
    if (target.kind !== 'command' && target.kind !== 'script' && task.policy.overlap !== undefined) {
      policyParts.push(task.policy.overlap === 'parallel' ? '重叠允许并行' : '重叠跳过')
    }
    if (target.kind !== 'command' && target.kind !== 'script' && task.policy.retry) {
      policyParts.push(`重试 ${task.policy.retry.maxRetries} 次 · 退避 ${task.policy.retry.backoffSeconds} 秒`)
    }
  } else if ((task.completedRuns ?? 0) > 0) {
    policyParts.push(`已完成自动执行 ${task.completedRuns} 次`)
  }
  return (
    <article data-schedule-id={task.record.id} className="grid min-w-0 gap-3 rounded-xl border p-4 text-sm wrap-anywhere">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{task.record.title}</h3>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">{task.status === 'active' ? '已启用' : '已停用'}</Badge>
          {pending ? <Badge variant="secondary">正在启动</Badge> : null}
        </div>
      </div>
      <p>{summaryText(task.record)}</p>
      <p>
        目标：{targetLabels[target.kind]}
        {target.kind === 'session' ? (
          ` · ${session?.title ?? target.sessionId.slice(0, 8)}`
        ) : target.kind === 'new-session' ? (
          <>
            {` · 项目 ${projectsById.get(task.projectId)?.name ?? task.projectId.slice(0, 8)} · 模型 ${modelSelectionLabel(target.model, models)} · 执行策略 ${executionPolicyLabel(target.executionPolicy)}`}
            {target.worktree ? ` · Worktree ${worktreeText(target.worktree)}` : ''}
          </>
        ) : target.kind === 'command' ? (
          ` · 项目 ${projectsById.get(task.projectId)?.name ?? task.projectId.slice(0, 8)} · 超时 ${target.timeoutSeconds} 秒 · cwd ${target.cwd ?? '项目根目录'} · 沙箱 ${commandPermissionLabels[target.permissionPreset]}`
        ) : (
          ` · 项目 ${projectsById.get(task.projectId)?.name ?? task.projectId.slice(0, 8)} · 超时 ${target.timeoutSeconds} 秒 · 沙箱 ${commandPermissionLabels[target.permissionPreset]}`
        )}
      </p>
      <p>
        {task.status === 'active' ? '下次计划时间（本机）' : '最后计划时间（本机）'}：<time dateTime={task.record.scheduledAt}>{timeText(task.record.scheduledAt)}</time>
      </p>
      {policyParts.length ? <p className="text-muted-foreground text-xs">策略：{policyParts.join(' · ')}</p> : null}
      {task.retryState ? (
        <p role="status" className="text-muted-foreground text-xs">
          等待重试（第 {task.retryState.attempts} 次，计划时间 <time dateTime={task.retryState.dueAt}>{timeText(task.retryState.dueAt)}</time>）
        </p>
      ) : null}
      {target.kind === 'command' || target.kind === 'script' ? (
        <PlainCodeBlock text={task.record.prompt} className="text-xs" />
      ) : (
        <p className="break-words whitespace-pre-wrap">{task.record.prompt}</p>
      )}
      <div className="flex flex-wrap gap-2">
        {sessionTargetId ? (
          <Button
            size="sm"
            variant="link"
            className="h-auto max-w-full justify-start py-2 text-left wrap-anywhere whitespace-normal"
            disabled={!session}
            aria-label={`打开会话 ${task.record.title} ${session?.title ?? sessionTargetId.slice(0, 8)}`}
            onClick={onOpen}
          >
            打开会话 · {session?.title ?? sessionTargetId.slice(0, 8)}
          </Button>
        ) : null}
        {task.status === 'active' ? (
          <Button size="sm" variant="outline" disabled={busy || pending} title="将触发系统确认" aria-label={`立即运行 ${task.record.title}`} onClick={onRun}>
            立即运行
          </Button>
        ) : null}
        {recurring && task.status === 'active' && !grouped ? (
          <Button size="sm" variant="outline" disabled={busy || pending} aria-label={`暂停日程 ${task.record.title}`} onClick={onPause}>
            暂停日程
          </Button>
        ) : null}
        {recurring && task.status === 'inactive' && !reconfirmBlocked && !grouped ? (
          <Button size="sm" variant="outline" disabled={busy || pending} aria-label={`重新确认并启用 ${task.record.title}`} onClick={onReconfirm}>
            重新确认并启用
          </Button>
        ) : null}
        {onEdit ? (
          <Button size="sm" variant="outline" disabled={busy || inactivated || pending} aria-label={`编辑日程 ${task.record.title}`} onClick={onEdit}>
            编辑日程
          </Button>
        ) : null}
        {onRemove ? (
          <Button size="sm" variant="outline" disabled={busy || pending} aria-label={`删除日程 ${task.record.title}`} onClick={onRemove}>
            删除日程
          </Button>
        ) : null}
      </div>
      {pending ? (
        <p role="status" className="text-muted-foreground text-xs">
          {target.kind === 'command'
            ? '正在启动命令执行，暂不能运行、暂停、编辑或删除。'
            : target.kind === 'script'
              ? '正在启动脚本执行，暂不能运行、暂停、编辑或删除。'
              : '正在启动结果会话，暂不能运行、暂停、编辑或删除。'}
        </p>
      ) : null}
      {reconfirmBlocked ? (
        <p role="status" className="text-muted-foreground text-xs">
          {expired && maxRunsReached ? '日程已过期且已达最大执行次数，请新建日程。' : expired ? '日程已过期，请新建日程。' : '已达最大执行次数，请新建日程。'}
        </p>
      ) : null}
      {inactivated && !recurring ? <p className="text-muted-foreground text-xs">一次性日程已停用，无法恢复；可重新创建日程。</p> : null}
      <ScheduleRuns task={task} executionKind={target.kind === 'command' ? 'command' : target.kind === 'script' ? 'script' : undefined} sessionsById={sessionsById} onOpenSession={onOpenSession} />
      {target.kind === 'session' ? <ScheduleDeliveries task={task} turns={turns} /> : null}
      <ScheduleTriggerSection task={task} view={automationApiView} loaded={automationApiLoaded} loadError={automationApiError} />
    </article>
  )
}

/** Loading, empty and populated directory states for the current schedule scope, including multi-project groups. */
export const SchedulesDirectoryList = ({
  directory,
  groups,
  sessionsById,
  projectsById,
  turnsById,
  busy,
  automationApiView,
  automationApiLoaded,
  automationApiError,
  onOpen,
  onOpenSession,
  onRun,
  onPause,
  onReconfirm,
  onEdit,
  onRemove,
  onGroupEdit,
  onGroupRemove,
  emptyText: emptyTextInput,
  status,
}: {
  directory: ScheduleDirectory | null
  groups: ReadonlyMap<string, ScheduleGroupView>
  sessionsById: ReadonlyMap<string, SessionEntry>
  projectsById: ReadonlyMap<string, { name: string }>
  turnsById: ReadonlyMap<string, { status: string }>
  busy: boolean
  automationApiView: AutomationApiView | null
  automationApiLoaded: boolean
  automationApiError: boolean
  onOpen: (task: ScheduleTask) => void
  onOpenSession: (sessionId: string) => void
  onRun: (task: ScheduleTask) => void
  onPause: (task: ScheduleTask) => void
  onReconfirm: (task: ScheduleTask) => void
  onEdit: (task: ScheduleTask) => void
  onRemove: (task: ScheduleTask) => void
  onGroupEdit: (source: ScheduleTask, tasks: ScheduleTask[]) => void
  onGroupRemove: (source: ScheduleTask, groupId: string) => void
  emptyText?: string | undefined
  status?: 'active' | 'inactive' | undefined
}): ReactElement => {
  const emptyText = emptyTextInput === undefined ? '暂无日程' : emptyTextInput
  if (!directory) return <ScheduleListSkeleton label="正在读取日程…" />
  if (!directory.tasks.length) return <p className="text-muted-foreground text-sm">{emptyText}</p>
  const seenGroups = new Set<string>()
  const rows = directory.tasks.flatMap((task): ScheduleDirectoryRow[] => {
    if (!task.groupId) return [{ kind: 'task', task }]
    if (seenGroups.has(task.groupId)) return []
    seenGroups.add(task.groupId)
    return [{ kind: 'group', groupId: task.groupId, tasks: directory.tasks.filter((entry) => entry.groupId === task.groupId) }]
  })
  const card = (task: ScheduleTask, grouped: boolean): ReactElement => (
    <ScheduleTaskCard
      key={task.record.id}
      task={task}
      session={task.target.kind === 'session' ? sessionsById.get(task.target.sessionId) : undefined}
      sessionsById={sessionsById}
      projectsById={projectsById}
      turns={turnsById}
      busy={busy}
      automationApiView={automationApiView}
      automationApiLoaded={automationApiLoaded}
      automationApiError={automationApiError}
      onOpen={(): void => onOpen(task)}
      onOpenSession={onOpenSession}
      onRun={(): void => onRun(task)}
      onPause={(): void => onPause(task)}
      onReconfirm={(): void => onReconfirm(task)}
      onEdit={grouped ? undefined : (): void => onEdit(task)}
      onRemove={grouped ? undefined : (): void => onRemove(task)}
      grouped={grouped}
    />
  )
  return (
    <>
      {rows.map((row) => {
        if (row.kind === 'task') return card(row.task, false)
        const source = row.tasks[0]!
        const group = groups.get(row.groupId)
        const cached = group?.tasks ?? []
        const fullGroupTasks: ScheduleTask[] = cached.length
          ? [
              ...cached.map((task) => row.tasks.find((current) => current.projectId === task.projectId) ?? task),
              ...row.tasks.filter((current) => !cached.some((task) => task.projectId === current.projectId)),
            ]
          : row.tasks
        const mergedTasks = status ? fullGroupTasks.filter((task) => task.status === status) : fullGroupTasks
        const activeCount = fullGroupTasks.filter((task) => task.status === 'active').length
        const inactiveCount = fullGroupTasks.length - activeCount
        const pendingGroup = fullGroupTasks.some((task) => task.pendingLaunch !== undefined)
        const uniqueProjectIds = fullGroupTasks.flatMap((task, index, all) => (all.findIndex((entry) => entry.projectId === task.projectId) === index ? [task.projectId] : []))
        const groupLoadingOrError = !group || group.loading || !!group.error
        const inactiveGroup = fullGroupTasks.some((task) => task.status === 'inactive')
        const countLabel =
          !group || (group.loading && !cached.length) ? '多项目组 · 读取副本…' : group.error && !cached.length ? '多项目组 · 仅本项目副本' : `多项目组 · ${fullGroupTasks.length} 个副本`
        return (
          <section key={row.groupId} data-schedule-group-id={row.groupId} className="grid min-w-0 gap-3 rounded-xl border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-medium">{source.record.title}</h3>
                <Badge variant="secondary">{countLabel}</Badge>
                <Badge variant="outline">已启用 {activeCount}</Badge>
                <Badge variant="outline">已停用 {inactiveCount}</Badge>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || pendingGroup || groupLoadingOrError || inactiveGroup}
                  aria-label={`编辑组日程 ${source.record.title}`}
                  onClick={(): void => onGroupEdit(source, mergedTasks)}
                >
                  编辑组日程
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || pendingGroup || groupLoadingOrError}
                  aria-label={`删除组日程 ${source.record.title}`}
                  onClick={(): void => onGroupRemove(source, row.groupId)}
                >
                  删除组日程
                </Button>
              </div>
            </div>
            <p className="text-muted-foreground text-xs">项目：{uniqueProjectIds.map((projectId) => projectsById.get(projectId)?.name ?? projectId.slice(0, 8)).join('、')}</p>
            {group?.error ? (
              <p role="alert" className="text-destructive text-xs">
                多项目组副本读取失败：{group.error}
                {cached.length ? '（显示已缓存副本）' : '（仅显示当前项目副本）'}
              </p>
            ) : null}
            {groupLoadingOrError ? <p className="text-muted-foreground text-xs">组副本尚未完整加载，暂不能编辑或删除组。</p> : null}
            {pendingGroup ? <p className="text-muted-foreground text-xs">组内存在正在启动的副本，暂不能编辑或删除组。</p> : null}
            {inactiveGroup ? <p className="text-muted-foreground text-xs">组内存在已停用副本，组日程已结束，不能编辑；请删除组日程后重新创建。</p> : null}
            {mergedTasks.map((task) => card(task, true))}
          </section>
        )
      })}
    </>
  )
}

/** Confirmation prompt for deleting one schedule task from the directory. */
export const ScheduleRemoveConfirm = ({ task, onCancel, onConfirm }: { task: ScheduleTask; onCancel: () => void; onConfirm: () => void }): ReactElement => (
  <ConfirmAction title={`删除日程“${task.record.title}”？`} confirm="删除日程" onCancel={onCancel} onConfirm={onConfirm} />
)

/** Retained-focus dialog hosting the schedule editor for create and edit modes. */
export const ScheduleEditorDialog = ({
  scope,
  sessions,
  projectId,
  sessionId,
  allowNewSession,
  editor,
  focus,
  close,
  done,
}: {
  scope: LocalScopeInput
  sessions: SessionEntry[]
  projectId?: string | undefined
  sessionId?: string | undefined
  allowNewSession?: boolean | undefined
  editor: ScheduleEditorTarget | null
  focus: ReturnType<typeof useDialogReturnFocus>
  close: () => void
  done: () => void
}): ReactElement => (
  <Dialog
    open={editor !== null}
    onOpenChange={(value): void => {
      if (!value) close()
    }}
  >
    <DialogContent className="max-h-[85vh] overflow-y-auto" {...focus}>
      <DialogHeader>
        <DialogTitle>{editor === 'new' ? '新建日程' : editor && (editor.task.groupId || (editor.groupTasks?.length ?? 0) > 1) ? '编辑组日程' : '编辑日程'}</DialogTitle>
        <DialogDescription>定时向已有会话投递输入、在指定项目新建独立会话，或在受监督沙箱中执行固定命令/脚本；也可选择多个项目创建组日程。</DialogDescription>
      </DialogHeader>
      {editor ? (
        <ScheduleEditor
          key={editor === 'new' ? 'new' : (editor.task.groupId ?? editor.task.record.id)}
          scope={scope}
          sessions={sessions}
          task={editor === 'new' ? undefined : editor.task}
          groupTasks={editor === 'new' ? undefined : editor.groupTasks}
          selected={sessionId}
          selectedProjectId={projectId}
          allowNewSession={allowNewSession !== false}
          close={close}
          done={done}
        />
      ) : null}
    </DialogContent>
  </Dialog>
)
