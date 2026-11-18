import { useShallow } from 'zustand/react/shallow'
import type { LocalScopeInput } from '@workspace/shared'
import { chatDocument, chatText } from '@workspace/shared/sessions'
import { lazyContent } from '../app/content-boundary.tsx'
import { changeResourceLayout, loadResourceSession, resourceSessionKey, useResourceState } from './resources/resource-state.ts'
import { useEffect, useState, type ReactElement } from 'react'
import { FileText, Monitor, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { SidebarTrigger } from '@workspace/ui/components/sidebar'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { refreshLocalView, useLocalView } from '../app/local-state.ts'
import { refreshWorkbench, resolveWorkbenchSelection, useWorkbench } from './workbench-state.ts'
import { usePreferenceView, usePreferencesReady } from '../settings/preferences.ts'
const TaskConversation = lazyContent(async () => ({ default: (await import('./conversation/task-conversation.tsx')).TaskConversation }), '会话')
const ResourceWorkspaces = lazyContent(async () => ({ default: (await import('./resources/resource-workspace.tsx')).ResourceWorkspaces }), '资源工作区')
import { NewTask } from './conversation/new-task.tsx'
import { TaskComposer } from './conversation/task-composer.tsx'
import { returnToConversation } from './resources/conversation-navigation.ts'
import { newConversation, useWorkspaceShell } from './workspace-shell.ts'

/** Keep draft keystrokes local to the composer instead of rerendering the workspace. */
const ProjectStart = (): ReactElement => {
  const draft = useWorkspaceShell((state) => state.draft)
  return (
    <div className="welcome-start">
      <TaskComposer
        submitLabel="创建项目并继续"
        document={chatDocument(draft)}
        onDocumentChange={(document): void => useWorkspaceShell.setState({ draft: chatText(document) })}
        onSubmit={(): void => useWorkspaceShell.setState({ projectOpen: true })}
      />
      <div className="welcome-action">
        <Button variant="link" onClick={(): void => useWorkspaceShell.setState({ projectOpen: true })}>
          创建项目
        </Button>
      </div>
    </div>
  )
}

/** Center the conversation and reveal resources on demand without losing the current task projection. */
export const HomePage = (): ReactElement => {
  const selection = useWorkbench(useShallow((state) => ({ projectId: state.projectId, selectedProjectId: resolveWorkbenchSelection(state.snapshot, state)?.projectId })))
  const local = useLocalView(
    useShallow((state) => {
      const snapshot = state.snapshot
      return snapshot
        ? {
            scopeId: snapshot.scopeId,
            generation: snapshot.generation,
            project: snapshot.projects.find((item) => item.id === selection.projectId) ?? snapshot.projects.find((item) => item.id === selection.selectedProjectId) ?? snapshot.projects[0],
          }
        : null
    }),
  )
  const error = useLocalView((state) => state.error)
  const projectOpen = useWorkspaceShell((state) => state.projectOpen)
  const ready = usePreferencesReady()
  const density = usePreferenceView((state) => state.preferences.density)
  const { creating, sessionId, sessionError } = useWorkspaceShell(useShallow((state) => ({ creating: state.creating, sessionId: state.sessionId, sessionError: state.sessionError })))
  const view = useWorkbench(
    useShallow((state) => {
      const selected = resolveWorkbenchSelection(state.snapshot, state)
      const projectId = local?.project?.id
      const row = state.snapshot?.control?.tasks.find((item) => item.task.task_id === selected?.taskId && item.task.project_id === projectId)
      return {
        projectId,
        row,
        title: row ? state.titles[row.task.task_id] : undefined,
        connected: state.snapshot?.connected ?? false,
        error: state.error,
        session: state.snapshot?.sessions.entries.find((entry) => entry.id === sessionId),
        conversationId: row
          ? (state.snapshot?.sessions.entries.find((entry) => entry.taskId === row.task.task_id || entry.rootTaskId === row.task.task_id)?.id ?? row.task.conversation?.id ?? row.task.task_id)
          : '',
      }
    }),
  )
  const { row, session, conversationId } = view
  const [detailsSession, setDetailsSession] = useState<string | null>(null)
  const project = local?.project
  const scope = local ? { scopeId: local.scopeId, generation: local.generation } : null
  const newTask = creating || !row
  useEffect((): void => {
    if (scope && project && ready && creating && !sessionId && !projectOpen) void newConversation(project.id)
  }, [scope?.scopeId, scope?.generation, project?.id, ready, creating, sessionId, projectOpen]) // eslint-disable-line react-hooks/exhaustive-deps
  const scopeId = local?.scopeId,
    generation = local?.generation,
    taskProjectId = row?.task.project_id,
    taskId = row?.task.task_id
  const resourceScope = scopeId && generation && taskProjectId && taskId && !newTask ? { scopeId, generation, projectId: taskProjectId, conversationId, taskId } : null
  const sessionKey = resourceScope ? resourceSessionKey(resourceScope) : ''
  const { resourcesReady, resultsOpen, resourceError } = useResourceState(
    useShallow((state) => {
      const session = state.sessions[sessionKey]
      return {
        resourcesReady: session?.ready === true,
        resultsOpen: session?.ready === true && session.layout.mode !== 'hidden',
        resourceError: session?.layout.mode !== 'hidden' && session?.ready ? '' : session?.error,
      }
    }),
  )
  const [resourcesVisited, setResourcesVisited] = useState(false)
  if (resultsOpen && !resourcesVisited) setResourcesVisited(true)
  useEffect((): void => {
    if (scopeId && generation && taskProjectId && taskId && !newTask) void loadResourceSession({ scopeId, generation, projectId: taskProjectId, conversationId, taskId })
  }, [scopeId, generation, taskProjectId, taskId, conversationId, newTask])
  /** Hide without unmounting any open resource, and restore toolbar focus. */
  const closeResults = (): void => {
    if (resourceScope) returnToConversation(resourceScope)
  }
  return (
    <div className="workspace" data-density={density}>
      <header className="workspace-toolbar">
        <SidebarTrigger />
        <div className="workspace-breadcrumb">
          <span>{project?.name ?? 'Twilight Harness'}</span>
          <span aria-hidden="true">/</span>
          <h1>{newTask ? (session?.title ?? '新会话') : (view.title ?? `任务 ${row.task.task_id.slice(0, 8)}`)}</h1>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <RefreshWorkbenchButton scope={scope} />
          {!newTask ? (
            <Button id="execution-details-trigger" variant="ghost" size="sm" aria-label="执行详情" title="执行详情" onClick={(): void => setDetailsSession(sessionKey)}>
              <SlidersHorizontal data-icon="inline-start" />
              <span className="toolbar-label">执行详情</span>
            </Button>
          ) : null}
          <Button
            id="results-trigger"
            variant="ghost"
            size="sm"
            disabled={!resourcesReady}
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
      {resourceError ? (
        <Alert variant="destructive" className="workspace-alert">
          <AlertDescription>
            {resourceError}
            <Button
              variant="outline"
              onClick={(): void => {
                if (!resourceScope) return
                if (resourcesReady) changeResourceLayout(sessionKey, { mode: 'normal' })
                else void loadResourceSession(resourceScope, true)
              }}
            >
              {resourcesReady ? '管理标签' : '重试读取资源布局'}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="workspace-body" data-results-open={resultsOpen}>
        <section aria-label="对话" className="conversation-pane" hidden={resultsOpen}>
          {newTask ? (
            <div className="welcome-view">
              <div className="welcome-heading">
                <h2>{session?.source ? '在分支中继续交流' : '开始一项任务'}</h2>
                {session?.source ? (
                  <p>
                    来源会话 {session.source.conversationId.slice(0, 8)} · 轮次任务 {session.source.taskId.slice(0, 8)} v{session.source.version} · 尚未执行
                  </p>
                ) : null}
              </div>
              {window.harness && (!local || !ready) ? (
                <div role="status" className="flex w-full max-w-xl flex-col gap-4">
                  <Skeleton className="h-28 w-full" />
                  <p className="text-muted-foreground text-sm">{error ? '工作区读取未完成。' : '正在恢复工作区…'}</p>
                  <Button
                    variant="outline"
                    onClick={(): void => {
                      void refreshLocalView()
                    }}
                  >
                    重试读取
                  </Button>
                </div>
              ) : scope && project && !sessionId ? (
                <div role="status">
                  {sessionError ? (
                    <Button variant="outline" onClick={() => void newConversation(project.id)}>
                      重试打开会话
                    </Button>
                  ) : (
                    '正在打开会话…'
                  )}
                </div>
              ) : scope && project && sessionId ? (
                <NewTask
                  key={`${scope.scopeId}:${scope.generation}:${project.id}:${sessionId}`}
                  scope={scope}
                  sessionId={sessionId}
                  projectId={project.id}
                  onCreated={(): void => useWorkspaceShell.setState({ creating: false, draft: '', sessionId: undefined })}
                />
              ) : (
                <ProjectStart />
              )}
            </div>
          ) : scope && row ? (
            <TaskConversation
              key={`${scope.scopeId}:${scope.generation}:${row.task.conversation?.id ?? row.task.task_id}`}
              scope={scope}
              row={row}
              visible={!resultsOpen}
              detailsOpen={detailsSession === sessionKey}
              onDetailsOpenChange={(open): void => setDetailsSession(open ? sessionKey : null)}
            />
          ) : null}
          <footer className="workspace-status">
            <Monitor aria-hidden="true" />
            <span>{!window.harness ? '界面预览 · 在桌面应用中开始任务' : !local ? '任务在此电脑执行' : view.connected ? '本机任务可用' : '连接未确认 · 已保留本机内容'}</span>
          </footer>
        </section>
        {resourcesVisited ? <ResourceWorkspaces selected={sessionKey} visible={resultsOpen} /> : null}
      </div>
    </div>
  )
}

/** Polling feedback belongs to the toolbar, not the retained conversation tree. */
const RefreshWorkbenchButton = ({ scope }: { scope: LocalScopeInput | null }): ReactElement => {
  const busy = useWorkbench((state) => state.busy)
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-8"
      aria-label="刷新工作台"
      disabled={!window.harness}
      aria-busy={busy}
      onClick={(): void => {
        if (scope) void refreshWorkbench(scope)
        void refreshLocalView()
      }}
    >
      <RefreshCw />
    </Button>
  )
}
