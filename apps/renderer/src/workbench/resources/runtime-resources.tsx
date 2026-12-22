import type { RuntimeResources } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { ChevronDown } from 'lucide-react'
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
          setPanel({ status: null, error: '无法读取内置运行环境，请重新读取。' })
          setLoaded(attempt)
        }
      })
    return (): void => {
      active = false
      unsubscribe()
    }
  }, [setPanel, attempt, setLoaded])
}

const RuntimeHeader = ({ loading, onReload }: { loading: boolean; onReload: () => void }): ReactElement => (
  <div className="settings-section-head">
    <h3 className="settings-section-title">内置运行环境</h3>
    <Button type="button" variant="ghost" size="sm" className="settings-text-action" disabled={!getDesktopBridge() || loading} onClick={onReload}>
      {loading ? '正在读取…' : '重新读取'}
    </Button>
  </div>
)

const RuntimeStatusDetails = ({ status }: { status: RuntimeResources | null }): ReactElement | null => {
  if (!status) return null
  return (
    <>
      <div className="settings-kv-list">
        {Object.entries(status.versions).map(([name, version]): ReactElement => (
          <div key={name} className="settings-kv-row">
            <span className="settings-kv-key">{name === 'office' ? 'LibreOffice Kit' : name === 'node' ? 'Node' : name === 'python' ? 'Python' : name}</span>
            <span className="settings-kv-value">{version}</span>
          </div>
        ))}
        <div className="settings-kv-row">
          <span className="settings-kv-key">平台</span>
          <span className="settings-kv-value is-muted">
            {status.platform} / {status.arch} · Office {status.officeEngine === 'wasm' ? 'WASM' : '原生引擎'}
          </span>
        </div>
      </div>
      <details className="settings-details">
        <summary>
          <span>Python 文档依赖（{Object.keys(status.pythonPackages).length}）</span>
          <ChevronDown aria-hidden="true" className="settings-details-chevron" />
        </summary>
        <div className="settings-details-body">
          <ul className="settings-status-line flex flex-col gap-1" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
            {Object.entries(status.pythonPackages).map(([name, version]): ReactElement => (
              <li key={name}>
                {name} {version}
              </li>
            ))}
          </ul>
        </div>
      </details>
      {status.progress ? (
        <p role="status" className="settings-status-line">
          {status.progress}
        </p>
      ) : null}
      {status.diagnostic ? (
        <p role={status.phase === 'failed' ? 'alert' : 'status'} className={status.phase === 'failed' ? 'settings-status-line is-error' : 'settings-status-line'}>
          {status.diagnostic.message}
        </p>
      ) : null}
    </>
  )
}

const RuntimeActions = ({ status, cancelling, onPrepare, onCancel }: { status: RuntimeResources | null; cancelling: boolean; onPrepare: () => void; onCancel: () => void }): ReactElement => (
  <div className="settings-form-actions">
    <Button type="button" variant="outline" disabled={!status || status.phase === 'preparing' || status.phase === 'unsupported' || cancelling} onClick={onPrepare}>
      {status?.phase === 'ready' ? '修复运行环境' : '准备 / 修复运行环境'}
    </Button>
    {status?.phase === 'preparing' ? (
      <Button type="button" variant="ghost" className="settings-quiet-action" disabled={cancelling} onClick={onCancel}>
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
      <RuntimeHeader loading={loading} onReload={(): void => setAttempt((value) => value + 1)} />
      {error ? null : (
        <p role="status" className="settings-status-line">
          {loading ? '正在读取…' : status ? labels[status.phase] : getDesktopBridge() ? '尚未读取状态' : '桌面应用中可用'}
        </p>
      )}
      <RuntimeStatusDetails status={status} />
      <RuntimeActions status={status} cancelling={cancelling} onPrepare={(): void => void prepare()} onCancel={(): void => void cancel()} />
      {error ? (
        <p role="alert" className="settings-status-line is-error">
          {error}
        </p>
      ) : null}
    </section>
  )
}
