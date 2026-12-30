/** Content-shaped skeletons for the workbench home, conversation and resource surfaces. */
import type { ReactElement } from 'react'
import { SidebarTrigger } from '@workspace/ui/components/sidebar'
import { Skeleton } from '@workspace/ui/components/skeleton'

/** Composer-sized placeholder matching the welcome/new-task input card and its captions. */
export const HomeComposerSkeleton = (): ReactElement => (
  <div className="composer-stack" aria-hidden="true">
    <div className="home-composer-skeleton">
      <div className="flex flex-col gap-3">
        <Skeleton className="h-5 w-2/3 max-w-md" />
        <Skeleton className="h-5 w-1/3 max-w-xs" />
      </div>
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <Skeleton className="h-8 w-24 rounded-md" />
          <Skeleton className="size-8 rounded-md" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="h-8 w-24 rounded-md" />
          <Skeleton className="size-8 rounded-lg" />
        </div>
      </div>
    </div>
    <div className="flex gap-2">
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-4 w-32" />
    </div>
    <Skeleton className="h-4 w-64 max-w-full" />
  </div>
)

/** Full workbench route fallback matching toolbar, welcome composer and status footer. */
export const HomePageSkeleton = (): ReactElement => (
  <div className="workspace" aria-busy="true">
    <header className="workspace-toolbar">
      <SidebarTrigger />
      <div className="workspace-breadcrumb" aria-hidden="true">
        <Skeleton className="h-4 w-24" />
        <span>/</span>
        <Skeleton className="h-4 w-28" />
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2" aria-hidden="true">
        <Skeleton className="size-8 rounded-md" />
        <Skeleton className="h-8 w-16 rounded-md" />
      </div>
    </header>
    <div className="workspace-body" role="status" aria-label="正在载入工作台…">
      <section aria-label="对话" className="conversation-pane">
        <div className="welcome-view">
          <div className="welcome-heading" aria-hidden="true">
            <div className="welcome-brand">
              <Skeleton className="size-9 rounded-lg" />
              <Skeleton className="h-8 w-36" />
            </div>
          </div>
          <div className="welcome-start">
            <HomeComposerSkeleton />
          </div>
        </div>
        <footer className="workspace-status" aria-hidden="true">
          <Skeleton className="size-4 rounded" />
          <Skeleton className="h-4 w-28" />
        </footer>
      </section>
    </div>
  </div>
)

/** Conversation fallback matching action bar, transcript column and docked composer. */
export const HomeConversationSkeleton = (): ReactElement => (
  <div role="status" aria-label="正在载入会话…" aria-busy="true" className="task-chat">
    <div className="conversation-actions" aria-hidden="true">
      <Skeleton className="h-8 w-28 rounded-md" />
      <Skeleton className="h-8 w-24 rounded-md" />
      <Skeleton className="h-8 w-20 rounded-md" />
    </div>
    <div className="conversation-scroll" aria-hidden="true">
      <div className="conversation-thread">
        <div className="conversation-turn">
          <div className="flex justify-end">
            <Skeleton className="h-12 w-2/3 max-w-sm rounded-xl" />
          </div>
          <div className="flex gap-3">
            <Skeleton className="size-6 shrink-0 rounded-md" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-4 w-4/5" />
              <Skeleton className="h-4 w-3/5" />
              <Skeleton className="h-4 w-2/5" />
            </div>
          </div>
        </div>
      </div>
    </div>
    <div className="conversation-dock" aria-hidden="true">
      <HomeComposerSkeleton />
    </div>
  </div>
)

/** Resource pane fallback matching the pane heading, picker, tabs and content surface. */
export const ResourceWorkspaceSkeleton = (): ReactElement => (
  <section role="status" aria-label="正在载入资源工作区…" aria-busy="true" className="results-pane resource-workspace">
    <div className="pane-heading" aria-hidden="true">
      <div className="flex items-center gap-4">
        <Skeleton className="h-8 w-24 rounded-md" />
        <Skeleton className="h-5 w-12 rounded-md" />
      </div>
      <Skeleton className="size-8 rounded-md" />
    </div>
    <div className="resource-picker flex flex-col gap-2" aria-hidden="true">
      <Skeleton className="h-4 w-16" />
      <div className="flex gap-2">
        <Skeleton className="h-9 max-w-sm flex-1 rounded-md" />
        <Skeleton className="h-8 w-20 rounded-md" />
      </div>
    </div>
    <div className="resource-tabs flex min-h-0 flex-1 flex-col" aria-hidden="true">
      <div className="resource-tab-list flex items-center gap-2">
        <Skeleton className="h-8 w-32 rounded-md" />
        <Skeleton className="h-8 w-24 rounded-md" />
      </div>
      <Skeleton className="m-6 h-48 flex-1 rounded-lg" />
    </div>
  </section>
)
