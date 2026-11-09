import { lazy, Suspense, type ReactElement } from 'react'
import { createHashRouter, RouterProvider } from 'react-router'

import { AppLayout } from '@/app/layout'
import { HomePage } from '@/pages/home'
import { NotFoundPage } from '@/pages/not-found'

const SettingsPage = lazy(() => import('@/pages/settings').then((module) => ({ default: module.SettingsPage })))

const router = createHashRouter([
  {
    path: '/',
    Component: AppLayout,
    children: [
      {
        index: true,
        Component: HomePage,
      },
      {
        path: 'settings',
        element: (
          <Suspense fallback={<p role="status">正在加载设置…</p>}>
            <SettingsPage />
          </Suspense>
        ),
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
