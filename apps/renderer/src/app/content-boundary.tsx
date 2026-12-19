import { Component, type ReactNode } from 'react'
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
