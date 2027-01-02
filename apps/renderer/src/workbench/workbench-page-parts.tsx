/** Presentational toolbar, alerts, welcome/task panes and status footer for the workbench home page. */

import type { ReactElement } from 'react'
import { FileText, FolderOpen, Monitor, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { SidebarTrigger } from '@workspace/ui/components/sidebar'
import { TooltipHint } from '@workspace/ui/composites/tooltip-hint'
import { lazyContent } from '../app/lazy-content.tsx'
import { useAppToasts } from '../app/use-app-toasts.tsx'
import type { AppToastSpec } from '../app/app-toast.tsx'
import { refreshLocalView, useLocalView } from '../app/local-state.ts'
import { getDesktopBridge } from '../app/clients/sessions.ts'
import { refreshWorkbench, useWorkbench } from './workbench-state.ts'
import { newConversation, openProjectFolder, useWorkspaceShell } from './workspace-shell.ts'
import { NewTask } from './conversation/new-task.tsx'
import { HomeComposerSkeleton, HomeConversationSkeleton } from './workbench-skeletons.tsx'
import type { HomePageController } from './workbench-page-state.ts'

const TaskConversation = lazyContent(async () => ({ default: (await import('./conversation/task-conversation.tsx')).TaskConversation }), '会话', {
  fallback: <HomeConversationSkeleton />,
})

/** Open a local folder as a project without asking for a separate project name. */
const ProjectStart = (): ReactElement => {
  const busy = useLocalView((state) => state.busy)
  return (
    <div className="project-start">
      <img className="project-start-mark project-start-mark-light" src="./icon.png" width={72} height={72} alt="" />
      <img className="project-start-mark project-start-mark-dark" src="./icon-dark.png" width={72} height={72} alt="" />
      <h1>打开一个文件夹</h1>
      <Button
        className="project-start-action"
        disabled={busy}
        aria-busy={busy}
        onClick={(): void => {
          void openProjectFolder()
        }}
      >
        {busy ? <span className="project-start-spinner" aria-hidden="true" /> : <FolderOpen aria-hidden="true" />}
        <span>{busy ? '正在打开…' : '选择文件夹…'}</span>
      </Button>
    </div>
  )
}

/** Polling feedback belongs to the toolbar, not the retained conversation tree. */
const RefreshWorkbenchButton = ({ scope }: { scope: HomePageController['scope'] }): ReactElement => {
  const busy = useWorkbench((state) => state.busy)
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-8"
      aria-label="刷新工作台"
      disabled={!getDesktopBridge()}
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

/** Workspace breadcrumb, details trigger, resource trigger and refresh control. */
export const HomePageToolbar = ({ controller }: { controller: HomePageController }): ReactElement => {
  const { local, view, row, session, newTask, scope, sessionKey, setDetailsSession, resultsOpen, closeResults, resourcesReady, changeResourceLayout } = controller
  const project = local?.project
  if (!project) {
    return (
      <header className="workspace-toolbar">
        <SidebarTrigger />
        <span className="workspace-toolbar-title">Twilight Harness</span>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <RefreshWorkbenchButton scope={scope} />
        </div>
      </header>
    )
  }
  return (
    <header className="workspace-toolbar">
      <SidebarTrigger />
      <div className="workspace-breadcrumb">
        <span>{project.name}</span>
        <span aria-hidden="true">/</span>
        <h1>{newTask ? (session?.title ?? '新会话') : (view.title ?? `任务 ${row!.task.task_id.slice(0, 8)}`)}</h1>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <RefreshWorkbenchButton scope={scope} />
        {!newTask ? (
          <TooltipHint content="执行详情">
            <Button id="execution-details-trigger" variant="ghost" size="sm" aria-label="执行详情" onClick={(): void => setDetailsSession(sessionKey)}>
              <SlidersHorizontal data-icon="inline-start" />
              <span className="toolbar-label">执行详情</span>
            </Button>
          </TooltipHint>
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
  )
}

/** Workspace-level errors and retryable resource layout failures. */
export const HomePageAlerts = ({ controller }: { controller: HomePageController }): null => {
  const { local, ready, error, view, sessionError, resourceError, resourceScope, resourcesReady, sessionKey, loadResourceSession, changeResourceLayout } = controller
  const loadingFallback = !!getDesktopBridge() && (!local || !ready)
  const pageError = sessionError || view.error || (loadingFallback ? '' : error)
  const toasts: AppToastSpec[] = [
    ...(pageError ? [{ id: 'home-page-error', role: 'alert' as const, message: pageError }] : []),
    ...(resourceError
      ? [
          {
            id: 'home-resource-error',
            role: 'alert' as const,
            message: resourceError,
            actions: [
              {
                label: resourcesReady ? '管理标签' : '重试读取资源布局',
                onClick: (): void => {
                  if (!resourceScope) return
                  if (resourcesReady) changeResourceLayout(sessionKey, { mode: 'normal' })
                  else void loadResourceSession(resourceScope, true)
                },
              },
            ],
          },
        ]
      : []),
  ]
  useAppToasts(toasts)
  return null
}

const WelcomeHeading = ({ session }: { session: HomePageController['session'] }): ReactElement => (
  <div className="welcome-heading">
    <div className="welcome-brand">
      <img className="welcome-brand-mark welcome-brand-mark-light" src="./icon.png" width={36} height={36} alt="" />
      <img className="welcome-brand-mark welcome-brand-mark-dark" src="./icon-dark.png" width={36} height={36} alt="" />
      <h2>{session?.source ? '在分支中继续交流' : '开始一项任务'}</h2>
    </div>
    {session?.source ? (
      <p>
        来源会话 {session.source.conversationId.slice(0, 8)} · 轮次任务 {session.source.taskId.slice(0, 8)} v{session.source.version} · 尚未执行
      </p>
    ) : null}
  </div>
)

const WorkspaceLoadingNotice = ({ error }: { error: string | null }): ReactElement =>
  error ? (
    <div role="alert" className="welcome-start">
      <div className="flex flex-col gap-4">
        <p className="text-sm">工作区读取失败：{error}</p>
        <Button
          variant="outline"
          onClick={(): void => {
            void refreshLocalView()
          }}
        >
          重试读取
        </Button>
      </div>
    </div>
  ) : (
    <div role="status" aria-label="正在恢复工作区…" aria-busy="true" className="welcome-start">
      <HomeComposerSkeleton />
    </div>
  )

const SessionOpeningNotice = ({ sessionError, projectId }: { sessionError: string | null | undefined; projectId: string }): ReactElement => (
  <div role={sessionError ? 'alert' : 'status'} aria-busy={!sessionError} aria-label={sessionError ? undefined : '正在打开会话…'} className="welcome-start">
    {sessionError ? (
      <>
        <p className="text-sm">无法打开会话：{sessionError}</p>
        <Button variant="outline" onClick={() => void newConversation(projectId)}>
          重试打开会话
        </Button>
      </>
    ) : (
      <HomeComposerSkeleton />
    )}
  </div>
)

/** New-task welcome placeholder, opening status or active NewTask composer. */
const WelcomeView = ({ controller }: { controller: HomePageController }): ReactElement => {
  const { local, error, ready, scope, sessionId, sessionError, session } = controller
  const project = local?.project
  const empty = Boolean(local && !project)
  return (
    <div className={empty ? 'welcome-view welcome-view-start' : 'welcome-view'}>
      {empty ? (
        <ProjectStart />
      ) : (
        <>
          <WelcomeHeading session={session} />
          {getDesktopBridge() && (!local || !ready) ? (
            <WorkspaceLoadingNotice error={error} />
          ) : scope && project && !sessionId ? (
            <SessionOpeningNotice sessionError={sessionError} projectId={project.id} />
          ) : scope && project && sessionId ? (
            <NewTask
              key={`${scope.scopeId}:${scope.generation}:${project.id}:${sessionId}`}
              scope={scope}
              sessionId={sessionId}
              projectId={project.id}
              onCreated={(): void => useWorkspaceShell.setState({ creating: false, draft: '', sessionId: undefined })}
            />
          ) : null}
        </>
      )}
    </div>
  )
}

const WorkspaceStatusFooter = ({ controller }: { controller: HomePageController }): ReactElement | null => {
  if (getDesktopBridge() && controller.local && controller.view.connected) return null
  return (
    <footer className="workspace-status">
      <Monitor aria-hidden="true" />
      <span>{!getDesktopBridge() ? '界面预览 · 在桌面应用中开始任务' : !controller.local ? '任务在此电脑执行' : '本机连接异常 · 已保留本机内容'}</span>
    </footer>
  )
}

/** Conversation pane showing welcome flow or retained task conversation with status footer. */
export const HomeConversationPane = ({ controller }: { controller: HomePageController }): ReactElement => {
  const { newTask, scope, row, resultsOpen, detailsSession, sessionKey, setDetailsSession } = controller
  return (
    <section aria-label="对话" className="conversation-pane" hidden={resultsOpen}>
      {newTask ? (
        <WelcomeView controller={controller} />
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
      <WorkspaceStatusFooter controller={controller} />
    </section>
  )
}
