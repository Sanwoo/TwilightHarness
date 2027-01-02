import type { LocalScopeInput } from '@workspace/shared/shell'
import type { ScheduleEventTrigger, ScheduleEventTriggerDirectory, ScheduleHistoryRecord } from '@workspace/shared/schedules'
import type { SessionEntry } from '@workspace/shared/sessions'
import { Badge } from '@workspace/ui/components/badge'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog'
import { useEffect, useState, type ReactElement } from 'react'
import { toast } from 'sonner'
import { desktopClient } from '../app/clients/automation.ts'
import { settleAsync } from '../app/async-result.ts'
import { useLocalView } from '../app/local-state.ts'
import { useDialogReturnFocus } from '../hooks/use-dialog-return-focus.ts'
import { useVisiblePolling } from '../hooks/use-visible-polling.ts'
import { ScheduleListSkeleton } from './schedule-skeleton.tsx'
import { PlainCodeBlock } from '../workbench/markdown/code-block-view.tsx'
import { ScheduleCommandOutput } from './schedule-command-output.tsx'
import { ScheduleEventTriggerEditor } from './schedule-event-trigger-editor.tsx'
import { ScheduleRuns } from './schedule-runs.tsx'
import { commandPermissionLabels, errorText, executionPolicyLabel, modelSelectionLabel, runStatuses, targetLabels, timeText, worktreeText } from './schedule-utils.ts'

/** Project-level MCP event trigger directory with create, edit, delete and recent run visibility. */
export const ScheduleEventTriggersPanel = ({
  scope,
  projectId,
  sessions,
  sessionsById,
  projectsById,
  onOpenSession,
}: {
  scope: LocalScopeInput
  projectId: string
  sessions: SessionEntry[]
  sessionsById: ReadonlyMap<string, SessionEntry>
  projectsById: ReadonlyMap<string, { name: string }>
  onOpenSession: (sessionId: string) => void
}): ReactElement => {
  const { scopeId, generation } = scope
  const models = useLocalView((state) => state.snapshot?.models)
  const [revision, setRevision] = useState(0)
  const [directory, setDirectory] = useState<ScheduleEventTriggerDirectory | null>(null)
  const [history, setHistory] = useState<ScheduleHistoryRecord[]>([])
  const [readError, setReadError] = useState('')
  const [enabledServers, setEnabledServers] = useState<string[]>([])
  const [serverCatalogReady, setServerCatalogReady] = useState(false)
  const [serverError, setServerError] = useState('')
  const [historyError, setHistoryError] = useState('')
  const [editor, setEditor] = useState<ScheduleEventTrigger | 'new' | null>(null)
  const [busy, setBusy] = useState(false)
  const focus = useDialogReturnFocus()
  const directoryRevision = directory?.revision
  useVisiblePolling(
    JSON.stringify([scopeId, generation, projectId, revision]),
    2000,
    () => desktopClient.getScheduleEventTriggers({ scopeId, generation, projectId }),
    (value): void => {
      setDirectory(value)
      setReadError('')
    },
    (failure) => setReadError(errorText(failure, '事件触发器读取失败，请重试。')),
  )
  useEffect(() => {
    let active = true
    void settleAsync(() => desktopClient.getMcpSettings({ scopeId, generation })).then((outcome) => {
      if (!active) return
      if (outcome.ok) {
        const names = [...outcome.value.servers, ...(outcome.value.pluginServers ?? [])].filter((server) => server.enabled).map((server) => server.serverName)
        setEnabledServers([...new Set(names)])
        setServerCatalogReady(true)
        setServerError('')
      } else {
        // MCP settings are only used as an optional server-name suggestion list; backend still validates enabled servers.
        setEnabledServers([])
        setServerCatalogReady(false)
        setServerError(errorText(outcome.error, '请检查 MCP 设置后重试。'))
      }
    })
    return () => {
      active = false
    }
  }, [scopeId, generation, revision])
  useEffect(() => {
    let active = true
    void settleAsync(() => desktopClient.listScheduleRuns({ scopeId, generation, projectId, limit: 30 })).then((outcome) => {
      if (!active) return
      if (outcome.ok) {
        setHistory(outcome.value.records)
        setHistoryError('')
      } else {
        setHistory([])
        setHistoryError(errorText(outcome.error, '请刷新后重试。'))
      }
    })
    return () => {
      active = false
    }
  }, [scopeId, generation, projectId, revision, directoryRevision])
  const refresh = (): void => setRevision((saved) => saved + 1)
  const mutate = async (operation: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    const outcome = await settleAsync(operation)
    if (outcome.ok) refresh()
    else toast.error(errorText(outcome.error, '删除事件触发器失败，请刷新后重试。'), { id: 'event-trigger-operation' })
    setBusy(false)
  }
  const openSession = (sessionId: string): void => onOpenSession(sessionId)
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!projectId} onClick={() => setEditor('new')}>
          新建触发器
        </Button>
        <Button variant="outline" size="sm" onClick={refresh}>
          刷新触发器
        </Button>
      </div>
      {readError || serverError || historyError ? (
        <div className="grid gap-1">
          {readError ? (
            <p role="alert" className="text-destructive text-sm">
              {readError}
            </p>
          ) : null}
          {serverError ? (
            <p role="alert" className="text-destructive text-sm">
              读取已启用的 MCP 服务器失败：{serverError}
            </p>
          ) : null}
          {historyError ? (
            <p role="alert" className="text-destructive text-sm">
              读取最近运行记录失败：{historyError}
            </p>
          ) : null}
        </div>
      ) : null}
      {!directory && !readError ? (
        <ScheduleListSkeleton label="正在读取事件触发器…" />
      ) : directory && !directory.eventTriggers.length ? (
        <p className="text-muted-foreground text-sm">暂无事件触发器</p>
      ) : directory ? (
        directory.eventTriggers.map((trigger) => {
          const target = trigger.target
          const pending = !!trigger.pendingLaunch
          const targetSession = target.kind === 'session' ? sessionsById.get(target.sessionId) : undefined
          const projectName = projectsById.get(trigger.projectId)?.name ?? trigger.projectId.slice(0, 8)
          const completedRuns = trigger.completedRuns ?? 0
          const policyParts: string[] = []
          if (trigger.policy?.expiresAt) policyParts.push(`过期 ${timeText(trigger.policy.expiresAt)}`)
          if (trigger.policy?.maxRuns !== undefined) policyParts.push(`最大自动执行 ${trigger.policy.maxRuns} 次（已完成 ${completedRuns} 次）`)
          else policyParts.push(`已完成执行 ${completedRuns} 次`)
          const executionKind = target.kind === 'command' ? ('command' as const) : target.kind === 'script' ? ('script' as const) : undefined
          const latestRecord = executionKind ? history.find((record) => record.eventTriggerId === trigger.id) : undefined
          return (
            <article key={trigger.id} data-event-trigger-id={trigger.id} className="grid min-w-0 gap-3 rounded-xl border p-4 text-sm wrap-anywhere">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-medium">{trigger.title}</h3>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">{trigger.status === 'active' ? '已启用' : '已暂停'}</Badge>
                  {pending ? <Badge variant="secondary">正在启动</Badge> : null}
                </div>
              </div>
              <p>
                目标：{targetLabels[target.kind]}
                {target.kind === 'session' ? (
                  ` · ${targetSession?.title ?? target.sessionId.slice(0, 8)}`
                ) : target.kind === 'new-session' ? (
                  <>
                    {` · 项目 ${projectName} · 模型 ${modelSelectionLabel(target.model, models)} · 执行策略 ${executionPolicyLabel(target.executionPolicy)}`}
                    {target.worktree ? ` · Worktree ${worktreeText(target.worktree)}` : ''}
                  </>
                ) : target.kind === 'command' ? (
                  ` · 项目 ${projectName} · cwd ${target.cwd ?? '项目根目录'} · 超时 ${target.timeoutSeconds} 秒 · 沙箱 ${commandPermissionLabels[target.permissionPreset]}`
                ) : (
                  ` · 项目 ${projectName} · 超时 ${target.timeoutSeconds} 秒 · 沙箱 ${commandPermissionLabels[target.permissionPreset]}`
                )}
              </p>
              <p className="text-muted-foreground text-xs">策略：{policyParts.join(' · ')}</p>
              <p>
                MCP：{trigger.serverName} · 方法 {trigger.method}
              </p>
              {trigger.filter !== undefined ? <p className="text-muted-foreground text-xs">过滤：{JSON.stringify(trigger.filter)}</p> : null}
              {target.kind === 'command' || target.kind === 'script' ? (
                <PlainCodeBlock text={trigger.prompt} className="text-xs" />
              ) : (
                <p className="break-words whitespace-pre-wrap">{trigger.prompt}</p>
              )}
              <div className="flex flex-wrap gap-2">
                {target.kind === 'session' ? (
                  <Button
                    size="sm"
                    variant="link"
                    className="h-auto max-w-full justify-start py-2 text-left wrap-anywhere whitespace-normal"
                    disabled={!targetSession}
                    onClick={() => openSession(target.sessionId)}
                  >
                    打开会话 · {targetSession?.title ?? target.sessionId.slice(0, 8)}
                  </Button>
                ) : null}
                <Button size="sm" variant="outline" disabled={busy || pending} aria-label={`编辑触发器 ${trigger.title}`} onClick={() => setEditor(trigger)}>
                  编辑触发器
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || pending}
                  aria-label={`删除触发器 ${trigger.title}`}
                  onClick={() => void mutate(() => desktopClient.deleteScheduleEventTrigger({ ...scope, projectId: trigger.projectId, id: trigger.id }))}
                >
                  删除触发器
                </Button>
              </div>
              {pending ? (
                <p role="status" className="text-muted-foreground text-xs">
                  触发器正在启动，暂不能编辑、删除或切换状态。
                </p>
              ) : null}
              <ScheduleRuns task={trigger} executionKind={executionKind} sessionsById={sessionsById} onOpenSession={openSession} />
              {latestRecord ? (
                latestRecord.command ? (
                  <div className="grid gap-1">
                    <p className="text-muted-foreground text-xs">最近执行输出</p>
                    <ScheduleCommandOutput executionKind={latestRecord.executionKind ?? (target.kind === 'script' ? 'script' : 'command')} command={latestRecord.command} />
                  </div>
                ) : (
                  <p className="text-muted-foreground text-xs">
                    最近执行状态：{runStatuses[latestRecord.status] ?? latestRecord.status} · {latestRecord.reason ?? '无命令输出'}
                  </p>
                )
              ) : null}
            </article>
          )
        })
      ) : null}
      <p className="text-muted-foreground text-xs">
        MCP 事件 payload 为不可信数据，仅作为提示上下文，不会自动批准工具或权限。事件触发器仅在本应用运行且对应 MCP 服务器已连接时生效；存在频率限制，重叠触发会跳过并记录原因。
      </p>
      <Dialog
        open={editor !== null}
        onOpenChange={(value): void => {
          if (!value) setEditor(null)
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto" {...focus}>
          <DialogHeader>
            <DialogTitle>{editor === 'new' ? '新建事件触发器' : '编辑事件触发器'}</DialogTitle>
            <DialogDescription>收到指定 MCP 通知方法时触发：向已有会话投递提示词、在当前项目创建新会话，或在受监督沙箱中执行固定命令/脚本。</DialogDescription>
          </DialogHeader>
          {editor ? (
            <ScheduleEventTriggerEditor
              key={editor === 'new' ? 'new' : editor.id}
              scope={scope}
              projectId={projectId}
              sessions={sessions}
              trigger={editor === 'new' ? undefined : editor}
              enabledServers={enabledServers}
              serverCatalogReady={serverCatalogReady}
              done={(): void => {
                setEditor(null)
                refresh()
              }}
              close={(): void => setEditor(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  )
}
