import type { RuntimeResources } from '@workspace/shared'
import { Button } from '@workspace/ui/components/button'
import { useEffect, useState, type ReactElement } from 'react'
import { useMergeState } from '../../hooks/use-merge-state.ts'

const labels: Record<RuntimeResources['phase'], string> = {
  unprepared: '待准备',
  preparing: '准备中',
  ready: '已就绪',
  failed: '准备失败',
  cancelled: '已取消',
  unsupported: '平台暂不支持',
}

/** Display main-owned dependency health; no executable or installation path is accepted from the page. */
export const RuntimeResourcesPanel = (): ReactElement => {
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState(-1)
  const loading = !!window.harness && loaded !== attempt
  const [{ status, error, cancelling }, setPanel] = useMergeState((): { status: RuntimeResources | null; error: string | null; cancelling: boolean } => ({
    status: null,
    error: null,
    cancelling: false,
  }))
  useEffect((): (() => void) | undefined => {
    const bridge = window.harness
    if (!bridge) return
    let active = true
    const unsubscribe = bridge.onRuntimeResourcesChanged((status): void => {
      if (active) setPanel({ status })
    })
    void bridge
      .getRuntimeResources()
      .then((status): void => {
        if (active) {
          setPanel({ status, error: null })
          setLoaded(attempt)
        }
      })
      .catch((): void => {
        if (active) {
          setPanel({ error: '无法读取内置运行环境，请重新读取。' })
          setLoaded(attempt)
        }
      })
    return (): void => {
      active = false
      unsubscribe()
    }
  }, [setPanel, attempt])
  const prepare = async (): Promise<void> => {
    setPanel({ error: null })
    try {
      setPanel({ status: await window.harness!.prepareRuntimeResources() })
    } catch {
      setPanel({ error: '准备请求未完成，请重新读取状态后重试。' })
    }
  }
  const cancel = async (): Promise<void> => {
    setPanel({ cancelling: true, error: null })
    try {
      setPanel({ status: await window.harness!.cancelRuntimeResources() })
    } catch {
      setPanel({ error: '取消结果未确认，请重新读取状态。' })
    } finally {
      setPanel({ cancelling: false })
    }
  }
  return (
    <section aria-label="内置运行环境" className="settings-section">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-medium">内置运行环境</h2>
        <span role="status" className="text-muted-foreground text-sm">
          {loading ? '正在读取…' : status ? labels[status.phase] : window.harness ? '尚未读取状态' : '桌面应用中可用'}
        </span>
      </div>
      {status ? (
        <>
          <dl className="grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-4 text-sm">
            {Object.entries(status.versions).map(([name, version]): ReactElement => (
              <div key={name}>
                <dt className="text-muted-foreground">{name === 'office' ? 'LibreOffice Kit' : name === 'node' ? 'Node' : name === 'python' ? 'Python' : name}</dt>
                <dd className="mt-1 font-mono">{version}</dd>
              </div>
            ))}
          </dl>
          <p className="text-muted-foreground text-sm">
            {status.platform} / {status.arch} · Office {status.officeEngine === 'wasm' ? 'WASM' : '原生引擎'}
          </p>
          <details className="text-sm">
            <summary className="cursor-pointer">Python 文档依赖（{Object.keys(status.pythonPackages).length}）</summary>
            <ul className="text-muted-foreground mt-3 grid grid-cols-1 gap-1 @min-[480px]/settings-panel:grid-cols-2">
              {Object.entries(status.pythonPackages).map(([name, version]): ReactElement => (
                <li key={name}>
                  {name} {version}
                </li>
              ))}
            </ul>
          </details>
          {status.progress ? (
            <p role="status" className="text-muted-foreground text-sm">
              {status.progress}
            </p>
          ) : null}
          {status.diagnostic ? (
            <p role={status.phase === 'failed' ? 'alert' : 'status'} className={status.phase === 'failed' ? 'text-destructive text-sm break-words' : 'text-muted-foreground text-sm'}>
              {status.diagnostic.message}
            </p>
          ) : null}
        </>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <Button variant="outline" disabled={!window.harness || loading} onClick={() => setAttempt((value) => value + 1)}>
          {loading ? '正在读取…' : '重新读取'}
        </Button>
        <Button disabled={!status || status.phase === 'preparing' || status.phase === 'unsupported' || cancelling} onClick={prepare}>
          {status?.phase === 'ready' ? '修复运行环境' : '准备 / 修复运行环境'}
        </Button>
        {status?.phase === 'preparing' ? (
          <Button variant="outline" disabled={cancelling} onClick={cancel}>
            {cancelling ? '正在取消…' : '取消准备'}
          </Button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
    </section>
  )
}
