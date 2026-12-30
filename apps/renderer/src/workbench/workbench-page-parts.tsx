/** Presentational toolbar, alerts, welcome/task panes and status footer for the workbench home page. */

import { type ReactElement, useState } from 'react'
import { FileText, FolderOpen, Monitor, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { SidebarTrigger } from '@workspace/ui/components/sidebar'
import { TooltipHint } from '@workspace/ui/composites/tooltip-hint'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { lazyContent } from '../app/lazy-content.tsx'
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
  const error = useLocalView((state) => state.error)
  const [notice, setNotice] = useState('')
  return (
    <div className="welcome-start">
      <div className="project-folder-card">
        <div className="project-folder-icon" aria-hidden="true">
          <FolderOpen />
        </div>
        <div className="project-folder-copy">
          <h2>打开本地项目</h2>
          <p>选择一个文件夹作为项目；项目名称取自文件夹名，文件与会话归属于该项目。</p>
        </div>
        <Button
          disabled={busy}
          aria-busy={busy}
          onClick={(): void => {
            setNotice('')
            void openProjectFolder().then((result): void => {
              if (result?.notice) setNotice(result.notice)
            })
          }}
        >
          <FolderOpen data-icon="inline-start" />
          打开文件夹
        </Button>
      </div>
      {notice || error ? (
        <p role="alert" className="project-folder-notice">
          {notice || error}
        </p>
      ) : null}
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
  return (
    <header className="workspace-toolbar">
      <SidebarTrigger />
      <div className="workspace-breadcrumb">
        <span>{project?.name ?? 'Twilight Harness'}</span>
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
export const HomePageAlerts = ({ controller }: { controller: HomePageController }): ReactElement => {
  const { error, view, sessionError, resourceError, resourceScope, resourcesReady, sessionKey, loadResourceSession, changeResourceLayout } = controller
  return (
    <>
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
    </>
  )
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
        <p className="text-muted-foreground text-sm">工作区读取未完成。</p>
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
  <div role="status" aria-busy={!sessionError} aria-label={sessionError ? undefined : '正在打开会话…'} className="welcome-start">
    {sessionError ? (
      <Button variant="outline" onClick={() => void newConversation(projectId)}>
        重试打开会话
      </Button>
    ) : (
      <HomeComposerSkeleton />
    )}
  </div>
)

/** New-task welcome placeholder, opening status or active NewTask composer. */
const WelcomeView = ({ controller }: { controller: HomePageController }): ReactElement => {
  const { local, error, ready, scope, sessionId, sessionError, session } = controller
  const project = local?.project
  return (
    <div className="welcome-view">
      {local && !project ? (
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

const WorkspaceStatusFooter = ({ controller }: { controller: HomePageController }): ReactElement => (
  <footer className="workspace-status">
    <Monitor aria-hidden="true" />
    <span>{!getDesktopBridge() ? '界面预览 · 在桌面应用中开始任务' : !controller.local ? '任务在此电脑执行' : controller.view.connected ? '本机任务可用' : '连接未确认 · 已保留本机内容'}</span>
  </footer>
)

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
