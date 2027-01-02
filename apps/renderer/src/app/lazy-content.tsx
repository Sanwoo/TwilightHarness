/**
 * Module: renderer/app/lazy-content
 * Responsibility: retryable lazy route/panel content wrapper with a fresh lazy instance after failure.
 * Boundary: presentation only; never repeats a command or tool effect.
 */
import { Component, lazy, Suspense, type ComponentType, type FunctionComponent, type LazyExoticComponent, type ReactElement, type ReactNode } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Skeleton } from '@workspace/ui/components/skeleton'

/** React caches a rejected lazy loader; a retry must create a fresh lazy instance as well as reset its boundary. */
export const lazyContent = <P extends object>(load: () => Promise<{ default: FunctionComponent<P> }>, label: string, options: { fallback?: ReactNode } = {}): ComponentType<P> => {
  return class LazyContent extends Component<P, { failed: boolean; Content: LazyExoticComponent<FunctionComponent<P>> }> {
    state = { failed: false, Content: lazy(load) }
    static getDerivedStateFromError(): { failed: boolean } {
      return { failed: true }
    }
    render(): ReactElement {
      if (this.state.failed)
        return (
          <div role="alert" className="grid gap-3 p-4 text-sm">
            <p>{label}加载失败，请重试。</p>
            <Button variant="outline" onClick={() => this.setState({ failed: false, Content: lazy(load) })}>
              重新加载{label}
            </Button>
          </div>
        )
      const Content = this.state.Content
      return (
        <Suspense
          fallback={
            options.fallback !== undefined ? (
              options.fallback
            ) : (
              <div role="status" aria-busy="true" aria-label={`正在载入${label}…`} className="flex flex-col gap-3 p-4">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-32 w-full" />
              </div>
            )
          }
        >
          <Content {...this.props} />
        </Suspense>
      )
    }
  }
}
