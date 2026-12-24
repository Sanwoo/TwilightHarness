/** Runtime phase, probe metrics and probe error sections shared by the execution and runtime settings view. */

import type { RuntimeStatus } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import type { ReactElement } from 'react'
import { getDesktopBridge } from '../app/clients/settings.ts'
import { runtimePhaseLabels } from './runtime-status-labels.ts'

/** Runtime phase and current probe activity in the shared settings key/value language. */
export const RuntimeStatusSection = ({ status }: { status: RuntimeStatus | null }): ReactElement => (
  <section aria-label="Runtime 状态" className="settings-section">
    <h3 className="settings-section-title">运行状态</h3>
    <div className="settings-kv-list">
      <div className="settings-kv-row">
        <span className="settings-kv-key">运行状态</span>
        <span className="settings-kv-value">{status ? runtimePhaseLabels[status.phase] : getDesktopBridge() ? '正在连接' : '浏览器预览'}</span>
      </div>
      <div className="settings-kv-row">
        <span className="settings-kv-key">当前任务</span>
        <span className="settings-kv-value">{status?.probeRunning ? '探针运行中' : '空闲'}</span>
      </div>
    </div>
  </section>
)

/** Offline probe entry with completion count, primary action and retry feedback. */
export const RuntimeProbeSection = ({
  status,
  error,
  readError,
  startProbe,
}: {
  status: RuntimeStatus | null
  error: string | null
  readError: string | null
  startProbe: () => Promise<void>
}): ReactElement => (
  <section aria-label="本地探针" className="settings-section">
    <div className="settings-section-head">
      <h3 className="settings-section-title">本地探针</h3>
      <span className="settings-row-meta">
        {status ? `已完成 ${status.completedProbes} 次 · ${status.probeRunning ? '探针运行中' : '空闲'}` : getDesktopBridge() ? '等待 Runtime 状态' : '桌面应用中可用'}
      </span>
    </div>
    <p className="settings-status-line">检查本地 Runtime、存储恢复与检查点。约需 2 秒，可在运行时最小化窗口。</p>
    <div className="settings-form-actions is-tight">
      <Button
        type="button"
        variant="outline"
        onClick={(): void => {
          void startProbe()
        }}
        disabled={status?.phase !== 'ready' || status.probeRunning}
      >
        {status?.probeRunning ? '正在保存检查点…' : '运行离线探针'}
      </Button>
    </div>
    {error || readError || status?.error ? (
      <p role="alert" className="settings-status-line is-error">
        {error ?? readError ?? status?.error}
      </p>
    ) : null}
  </section>
)
