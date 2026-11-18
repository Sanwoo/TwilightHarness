import { Component, lazy, Suspense, type ComponentType, type FunctionComponent, type LazyExoticComponent, type ReactElement, type ReactNode } from 'react'
import { Button } from '@workspace/ui/components/button'

/** Retrying a display never resubmits a command or repeats a tool operation. */
export class ContentBoundary extends Component<{ children: ReactNode; label?: string }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }
  render(): ReactNode {
    if (!this.state.failed) return this.props.children
    return (
      <div role="alert" className="grid gap-3 p-4 text-sm">
        <p>{this.props.label ?? '内容'}暂时无法显示。</p>
        <Button variant="outline" onClick={() => this.setState({ failed: false })}>
          重新显示
        </Button>
      </div>
    )
  }
}

/** React caches a rejected lazy loader; a retry must create a fresh lazy instance as well as reset its boundary. */
// eslint-disable-next-line react-refresh/only-export-components -- Factories are invoked once at module scope; retries replace only the failed lazy instance.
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
            <p>{label}暂时无法显示。</p>
            <Button variant="outline" onClick={() => this.setState({ failed: false, Content: lazy(load) })}>
              重新显示{label}
            </Button>
          </div>
        )
      const Content = this.state.Content
      return (
        <Suspense
          fallback={
            options.fallback ?? (
              <p role="status" className="p-4 text-sm">
                正在载入{label}…
              </p>
            )
          }
        >
          <Content {...this.props} />
        </Suspense>
      )
    }
  }
}
