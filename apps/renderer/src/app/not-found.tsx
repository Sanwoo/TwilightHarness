import type { ReactElement } from 'react'
import { Link } from 'react-router'
import { SidebarTrigger } from '@workspace/ui/components/sidebar'

/** Render a recoverable missing-route page. */
export const NotFoundPage = (): ReactElement => {
  return (
    <div className="workspace">
      <header className="workspace-toolbar">
        <SidebarTrigger />
        <h1 className="text-sm font-medium">页面未找到</h1>
      </header>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-y-auto p-6 text-center">
        <p className="text-muted-foreground font-mono text-sm">404</p>
        <h2 className="text-2xl font-medium">页面未找到</h2>
        <Link viewTransition className="text-brand text-sm underline underline-offset-4" to="/">
          返回首页
        </Link>
      </div>
    </div>
  )
}
