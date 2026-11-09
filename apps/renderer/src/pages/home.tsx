import { useShallow } from 'zustand/react/shallow'
import { chatDocument, chatText } from '@workspace/contracts'
import { ResourceWorkspaces } from '../resources/resource-workspace.tsx'
import { changeResourceLayout, loadResourceSession, resourceSessionKey, useResourceState } from '../resources/resource-state.ts'
import { useEffect, useState, type ReactElement } from 'react'
import { FileText, Monitor, Moon, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { SidebarTrigger } from '@workspace/ui/components/sidebar'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { refreshLocalView, useLocalView } from '../app/local-state.ts'
import { refreshWorkbench, resolveWorkbenchSelection, useWorkbench } from '../app/workbench-state.ts'
import { usePreferences, usePreferencesReady } from '../settings/preferences.ts'
import { TaskConversation } from '../conversation/task-conversation.tsx'
import { NewTask } from '../conversation/new-task.tsx'
import { TaskComposer } from '../conversation/task-composer.tsx'
import { newConversation, useWorkspaceShell } from '../app/workspace-shell.ts'
import { WorkspaceSplit } from '../app/workspace-split.tsx'

/** Center the conversation and reveal resources on demand without losing the current task projection. */
export const HomePage = (): ReactElement => {
  const local = useLocalView((state) => state.snapshot)
  const error = useLocalView((state) => state.error)
  const ready = usePreferencesReady()
  const preferences = usePreferences()
  const view = useWorkbench(useShallow((state) => ({ snapshot: state.snapshot, projectId: state.projectId, taskId: state.taskId, titles: state.titles, busy: state.busy, error: state.error })))
  const { creating, draft, sessionId, sessionError } = useWorkspaceShell()
  const session = view.snapshot?.sessions.entries.find((entry) => entry.id === sessionId)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const selected = resolveWorkbenchSelection(view.snapshot, view)
  const project = local?.projects.find((item): boolean => item.id === view.projectId) ?? local?.projects.find((item): boolean => item.id === selected?.projectId) ?? local?.projects[0]
  const row = view.snapshot?.control?.tasks.find((item): boolean => item.task.task_id === selected?.taskId && item.task.project_id === project?.id)
  const scope = local ? { scopeId: local.scopeId, generation: local.generation } : null
  const newTask = creating || !row
  useEffect((): void => {
    if (scope && project && ready && creating && !sessionId) void newConversation(project.id)
  }, [scope?.scopeId, scope?.generation, project?.id, ready, creating, sessionId]) // eslint-disable-line react-hooks/exhaustive-deps
  const conversationId = row
    ? (view.snapshot?.sessions.entries.find((entry) => entry.taskId === row.task.task_id || entry.rootTaskId === row.task.task_id)?.id ?? row.task.conversation?.id ?? row.task.task_id)
    : ''
  const scopeId = local?.scopeId,
    generation = local?.generation,
    taskProjectId = row?.task.project_id,
    taskId = row?.task.task_id
  const resourceScope = scopeId && generation && taskProjectId && taskId && !newTask ? { scopeId, generation, projectId: taskProjectId, conversationId, taskId } : null
  const sessionKey = resourceScope ? resourceSessionKey(resourceScope) : ''
  const resourceSession = useResourceState((state) => state.sessions[sessionKey])
  const resultsOpen = resourceSession?.ready === true && resourceSession.layout.mode !== 'hidden'
  const resultsExpanded = resourceSession?.layout.mode === 'maximized'
  useEffect((): void => {
    if (scopeId && generation && taskProjectId && taskId && !newTask) void loadResourceSession({ scopeId, generation, projectId: taskProjectId, conversationId, taskId })
  }, [scopeId, generation, taskProjectId, taskId, conversationId, newTask])
  /** Hide without unmounting any open resource, and restore toolbar focus. */
  const closeResults = (): void => {
    changeResourceLayout(sessionKey, { mode: 'hidden' })
    document.getElementById('results-trigger')?.focus()
  }
  return (
    <div className="workspace" data-density={preferences.density}>
      <header className="workspace-toolbar">
        <SidebarTrigger />
        <div className="workspace-breadcrumb">
          <span>{project?.name ?? 'Twilight Harness'}</span>
          <span aria-hidden="true">/</span>
          <h1>{newTask ? (session?.title ?? '新会话') : (view.titles[row.task.task_id] ?? `任务 ${row.task.task_id.slice(0, 8)}`)}</h1>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            aria-label="刷新工作台"
            disabled={!scope}
            aria-busy={view.busy}
            onClick={(): void => {
              if (scope) {
                void refreshWorkbench(scope)
                void refreshLocalView()
              }
            }}
          >
            <RefreshCw />
          </Button>
          {!newTask ? (
            <Button id="execution-details-trigger" variant="ghost" size="sm" onClick={(): void => setDetailsOpen(true)}>
              <SlidersHorizontal data-icon="inline-start" />
              <span className="toolbar-label">执行详情</span>
            </Button>
          ) : null}
          <Button
            id="results-trigger"
            variant="ghost"
            size="sm"
            disabled={!resourceSession?.ready}
            aria-expanded={resultsOpen}
            aria-controls="workspace-results"
            onClick={(): void => {
              if (resultsOpen) closeResults()
              else changeResourceLayout(sessionKey, { mode: 'normal' })
            }}
          >
            <FileText data-icon="inline-start" />
            资源
          </Button>
        </div>
      </header>
      {error || view.error || sessionError ? (
        <Alert variant="destructive" className="workspace-alert">
          <AlertDescription>{sessionError || error || view.error}</AlertDescription>
        </Alert>
      ) : null}
      {resourceSession?.error && !resourceSession.ready ? (
        <Alert variant="destructive" className="workspace-alert">
          <AlertDescription>
            {resourceSession.error}
            <Button
              variant="outline"
              onClick={(): void => {
                if (resourceScope) void loadResourceSession(resourceScope, true)
              }}
            >
              重试读取资源布局
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="workspace-body" data-results-open={resultsOpen}>
        <WorkspaceSplit
          open={resultsOpen}
          expanded={resultsExpanded}
          ratio={resourceSession?.layout.conversationRatio ?? 55}
          onRatio={(ratio): void => changeResourceLayout(sessionKey, { conversationRatio: ratio })}
          conversation={
            <section aria-label="对话" className="conversation-pane">
              {newTask ? (
                <div className="welcome-view">
                  <div className="welcome-heading">
                    <Moon className="welcome-mark" aria-hidden="true" />
                    <h2>{session?.source ? '在分支中继续交流' : '今天，我们一起完成什么？'}</h2>
                    {session?.source ? (
                      <p>
                        来源会话 {session.source.conversationId.slice(0, 8)} · 轮次任务 {session.source.taskId.slice(0, 8)} v{session.source.version} · 尚未执行
                      </p>
                    ) : null}
                  </div>
                  {local && !ready ? (
                    <div role="status" className="flex w-full max-w-xl flex-col gap-4">
                      <Skeleton className="h-28 w-full" />
                      <p className="text-muted-foreground text-sm">正在恢复工作区…</p>
                      <Button
                        variant="outline"
                        onClick={(): void => {
                          void refreshLocalView()
                        }}
                      >
                        重试读取
                      </Button>
                    </div>
                  ) : scope && project ? (
                    <NewTask
                      key={`${scope.scopeId}:${project.id}:${sessionId ?? ''}`}
                      scope={scope}
                      projectId={project.id}
                      onCreated={(): void => useWorkspaceShell.setState({ creating: false, draft: '', sessionId: undefined })}
                    />
                  ) : (
                    <div className="welcome-start">
                      <TaskComposer
                        document={chatDocument(draft)}
                        onDocumentChange={(document): void => useWorkspaceShell.setState({ draft: chatText(document) })}
                        onSubmit={(): void => {
                          useWorkspaceShell.setState({ projectOpen: true })
                        }}
                      />
                      <p className="welcome-action">
                        创建本地工作区后开始对话。
                        <Button
                          variant="link"
                          onClick={(): void => {
                            useWorkspaceShell.setState({ projectOpen: true })
                          }}
                        >
                          创建项目
                        </Button>
                      </p>
                    </div>
                  )}
                </div>
              ) : scope && row ? (
                <TaskConversation
                  key={`${scope.scopeId}:${scope.generation}:${row.task.conversation?.id ?? row.task.task_id}`}
                  scope={scope}
                  row={row}
                  detailsOpen={detailsOpen}
                  onDetailsOpenChange={setDetailsOpen}
                />
              ) : null}
              <footer className="workspace-status">
                <Monitor aria-hidden="true" />
                <span>{!window.harness ? '界面预览 · 在桌面应用中开始任务' : !local ? '任务在此电脑执行' : view.snapshot?.connected ? '本机任务可用' : '连接未确认 · 已保留本机内容'}</span>
              </footer>
            </section>
          }
          results={<ResourceWorkspaces selected={sessionKey} />}
        />
      </div>
    </div>
  )
}
