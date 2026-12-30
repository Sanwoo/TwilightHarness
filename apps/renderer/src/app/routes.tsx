/**
 * Module: renderer/app/routes
 * Responsibility: route table definitions and route-level lazy loading/fallbacks.
 * Boundary: route config only; data access and side effects stay in route components.
 */
import { type RouteObject } from 'react-router'
import { SidebarTrigger } from '@workspace/ui/components/sidebar'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { lazyContent } from './lazy-content.tsx'
import { AppLayout } from './layout.tsx'
import { NotFoundPage } from './not-found.tsx'
import { HomePageSkeleton } from '@/workbench/workbench-skeletons'

const loadWorkbench = async () => ({ default: (await import('@/workbench/workbench-page')).HomePage })
const RetryWorkbench = lazyContent(loadWorkbench, '工作台')
const SettingsPage = lazyContent(async () => ({ default: (await import('@/settings/settings-page')).SettingsPage }), '设置', {
  fallback: (
    <div className="settings-page" aria-busy="true">
      <header className="workspace-toolbar">
        <SidebarTrigger />
        <h1 className="text-sm font-medium">本机设置</h1>
      </header>
      <div className="settings-content" role="status" aria-label="正在加载设置…" aria-busy="true">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-40 w-full" />
      </div>
    </div>
  ),
})

const ScheduledPage = lazyContent(async () => ({ default: (await import('@/automation/scheduled-page')).ScheduledPage }), '定时任务', {
  fallback: (
    <div className="scheduled-page" aria-busy="true">
      <header className="workspace-toolbar">
        <SidebarTrigger />
        <h1 className="text-sm font-medium">定时任务</h1>
      </header>
      <div className="scheduled-content" role="status" aria-label="正在加载定时任务…" aria-busy="true">
        <div className="flex flex-wrap items-end justify-between gap-4" aria-hidden="true">
          <div className="flex min-w-0 flex-col gap-2">
            <Skeleton className="h-7 w-36" />
            <Skeleton className="h-4 w-80 max-w-full" />
          </div>
          <Skeleton className="h-9 w-64 max-w-full" />
        </div>
        <div className="flex flex-wrap gap-2" aria-hidden="true">
          <Skeleton className="h-8 w-20 rounded-md" />
          <Skeleton className="h-8 w-24 rounded-md" />
          <Skeleton className="h-8 w-20 rounded-md" />
        </div>
        <Skeleton className="h-44 w-full rounded-xl" aria-hidden="true" />
      </div>
    </div>
  ),
})

const PluginsPage = lazyContent(async () => ({ default: (await import('@/plugins/plugin-page')).PluginsPage }), '插件', {
  fallback: (
    <div className="plugin-shell" aria-busy="true">
      <header className="workspace-toolbar">
        <SidebarTrigger />
        <h1 className="text-sm font-medium">插件</h1>
      </header>
      <div className="settings-content" role="status" aria-label="正在加载插件…" aria-busy="true">
        <div className="flex flex-wrap items-center gap-2" aria-hidden="true">
          <Skeleton className="h-9 min-w-40 flex-1 rounded-md" />
          <Skeleton className="h-9 w-48 rounded-md" />
          <Skeleton className="size-9 rounded-md" />
        </div>
        <Skeleton className="mt-2 h-5 w-32" aria-hidden="true" />
        <div className="grid gap-2 sm:grid-cols-2" aria-hidden="true">
          <Skeleton className="h-20 w-full rounded-xl" />
          <Skeleton className="h-20 w-full rounded-xl" />
          <Skeleton className="h-20 w-full rounded-xl" />
          <Skeleton className="h-20 w-full rounded-xl" />
        </div>
      </div>
    </div>
  ),
})

/** Application route table shared by the hash router and route-level tests. */
export const appRoutes: RouteObject[] = [
  {
    path: '/',
    Component: AppLayout,
    children: [
      {
        index: true,
        lazy: { Component: async () => (await loadWorkbench()).default },
        hydrateFallbackElement: <HomePageSkeleton />,
        errorElement: <RetryWorkbench />,
      },
      {
        path: 'settings',
        Component: SettingsPage,
      },
      {
        path: 'scheduled',
        Component: ScheduledPage,
      },
      {
        path: 'plugins',
        Component: PluginsPage,
      },
      {
        path: '*',
        Component: NotFoundPage,
      },
    ],
  },
]
