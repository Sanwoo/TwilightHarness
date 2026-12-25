/** Hash router mounting the application route table for packaged file URLs. */
import type { ReactElement } from 'react'
import { createHashRouter, RouterProvider } from 'react-router'
import { appRoutes } from './routes.tsx'

const router = createHashRouter(appRoutes)

/** Mount the hash router so packaged file URLs support navigation. */
export const AppRouter = (): ReactElement => {
  return <RouterProvider router={router} />
}
