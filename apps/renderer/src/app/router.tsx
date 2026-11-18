import { lazyContent } from './content-boundary.tsx'
import { type ReactElement } from 'react'
import { createHashRouter, RouterProvider } from 'react-router'

import { AppLayout } from '@/app/layout'
import { NotFoundPage } from '@/app/not-found'
import { SidebarTrigger } from '@workspace/ui/components/sidebar'
import { Skeleton } from '@workspace/ui/components/skeleton'

const loadWorkbench = async () => ({ default: (await import('@/workbench/workbench-page')).HomePage })
const RetryWorkbench = lazyContent(loadWorkbench, '工作台')
const SettingsPage = lazyContent(async () => ({ default: (await import('@/settings/settings-page')).SettingsPage }), '设置', {
  fallback: (
    <div className="settings-page" aria-busy="true">
      <header className="workspace-toolbar">
        <SidebarTrigger />
        <h1 className="text-sm font-medium">本机设置</h1>
      </header>
      <div className="settings-content" role="status">
        <p className="text-muted-foreground text-sm">正在加载设置…</p>
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-40 w-full" />
      </div>
    </div>
  ),
})

const router = createHashRouter([
  {
    path: '/',
    Component: AppLayout,
    children: [
      {
        index: true,
        lazy: { Component: async () => (await loadWorkbench()).default },
        hydrateFallbackElement: (
          <p role="status" className="p-4 text-sm">
            正在载入工作台…
          </p>
        ),
        errorElement: <RetryWorkbench />,
      },
      {
        path: 'settings',
        Component: SettingsPage,
      },
      {
        path: '*',
        Component: NotFoundPage,
      },
    ],
  },
])

/** Mount the hash router so packaged file URLs support navigation. */
export const AppRouter = (): ReactElement => {
  return <RouterProvider router={router} />
}
