import { Component, type ReactElement, type ReactNode } from 'react'
import { Button } from '@workspace/ui/components/button'

interface Props {
  renderer: (props: { value: unknown }) => ReactElement
  value: unknown
  fallback?: ReactNode
}
interface State {
  failed: boolean
  renderer: Props['renderer']
}

/** Retry remounts only the view; it never repeats the underlying tool operation. */
export class PluginBoundary extends Component<Props, State> {
  state: State = { failed: false, renderer: this.props.renderer }

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true }
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.renderer !== state.renderer ? { failed: false, renderer: props.renderer } : null
  }

  render(): ReactNode {
    if (this.state.failed)
      return (
        <div className="flex flex-col gap-2">
          <p role="alert">插件界面加载失败，已隔离影响；可重试显示。</p>
          {this.props.fallback}
          <Button variant="outline" size="sm" onClick={() => this.setState({ failed: false })}>
            重试显示
          </Button>
        </div>
      )
    const Render = this.props.renderer
    return <Render value={this.props.value} />
  }
}
