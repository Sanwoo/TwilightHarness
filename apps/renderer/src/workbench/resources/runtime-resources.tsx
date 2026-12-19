import type { RuntimeResources } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { useEffect, useState, type ReactElement } from 'react'
import { useMergeState } from '../../hooks/use-merge-state.ts'
import { desktopClient, getDesktopBridge } from '../../app/clients/resources.ts'

const labels: Record<RuntimeResources['phase'], string> = {
  unprepared: '待准备',
  preparing: '准备中',
  ready: '已就绪',
  failed: '准备失败',
  cancelled: '已取消',
  unsupported: '平台暂不支持',
}

type RuntimePanelState = { status: RuntimeResources | null; error: string | null; cancelling: boolean }

const useRuntimeResourceStatus = (attempt: number, setLoaded: (attempt: number) => void, setPanel: (update: Partial<RuntimePanelState>) => void): void => {
  useEffect((): (() => void) | undefined => {
    const bridge = getDesktopBridge()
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
  }, [setPanel, attempt, setLoaded])
}

const RuntimeHeader = ({ loading, status }: { loading: boolean; status: RuntimeResources | null }): ReactElement => (
  <div className="flex flex-wrap items-center justify-between gap-3">
    <h2 className="text-lg font-medium">内置运行环境</h2>
    <span role="status" className="text-muted-foreground text-sm">
      {loading ? '正在读取…' : status ? labels[status.phase] : getDesktopBridge() ? '尚未读取状态' : '桌面应用中可用'}
    </span>
  </div>
)

const RuntimeStatusDetails = ({ status }: { status: RuntimeResources | null }): ReactElement | null =>
  !status ? null : (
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
  )

const RuntimeActions = ({
  status,
  loading,
  cancelling,
  onReload,
  onPrepare,
  onCancel,
}: {
  status: RuntimeResources | null
  loading: boolean
  cancelling: boolean
  onReload: () => void
  onPrepare: () => void
  onCancel: () => void
}): ReactElement => (
  <div className="flex flex-wrap gap-3">
    <Button variant="outline" disabled={!getDesktopBridge() || loading} onClick={onReload}>
      {loading ? '正在读取…' : '重新读取'}
    </Button>
    <Button disabled={!status || status.phase === 'preparing' || status.phase === 'unsupported' || cancelling} onClick={onPrepare}>
      {status?.phase === 'ready' ? '修复运行环境' : '准备 / 修复运行环境'}
    </Button>
    {status?.phase === 'preparing' ? (
      <Button variant="outline" disabled={cancelling} onClick={onCancel}>
        {cancelling ? '正在取消…' : '取消准备'}
      </Button>
    ) : null}
  </div>
)

/** Display main-owned dependency health; no executable or installation path is accepted from the page. */
export const RuntimeResourcesPanel = (): ReactElement => {
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState(-1)
  const loading = !!getDesktopBridge() && loaded !== attempt
  const [{ status, error, cancelling }, setPanel] = useMergeState((): RuntimePanelState => ({
    status: null,
    error: null,
    cancelling: false,
  }))
  useRuntimeResourceStatus(attempt, setLoaded, setPanel)
  const prepare = async (): Promise<void> => {
    setPanel({ error: null })
    try {
      setPanel({ status: await desktopClient.prepareRuntimeResources() })
    } catch {
      setPanel({ error: '准备请求未完成，请重新读取状态后重试。' })
    }
  }
  const cancel = async (): Promise<void> => {
    setPanel({ cancelling: true, error: null })
    try {
      setPanel({ status: await desktopClient.cancelRuntimeResources() })
    } catch {
      setPanel({ error: '取消结果未确认，请重新读取状态。' })
    } finally {
      setPanel({ cancelling: false })
    }
  }
  return (
    <section aria-label="内置运行环境" className="settings-section">
      <RuntimeHeader loading={loading} status={status} />
      <RuntimeStatusDetails status={status} />
      <RuntimeActions
        status={status}
        loading={loading}
        cancelling={cancelling}
        onReload={(): void => setAttempt((value) => value + 1)}
        onPrepare={(): void => void prepare()}
        onCancel={(): void => void cancel()}
      />
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
    </section>
  )
}
