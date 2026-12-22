/** Runtime phase, probe metrics and probe error section shared by the execution and runtime settings view. */

import type { RuntimeStatus } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import type { ReactElement } from 'react'
import { getDesktopBridge } from '../app/clients/settings.ts'
import { runtimePhaseLabels } from './runtime-status-labels.ts'

/** Runtime phase, probe metrics and retry feedback. */
export const RuntimeDiagnosticsSection = ({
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
  <>
    <section aria-label="Runtime 状态" className="settings-section">
      <h3 className="settings-section-title">状态</h3>
      <div className="settings-kv-list">
        <div className="settings-kv-row">
          <span className="settings-kv-key">运行状态</span>
          <span className="settings-kv-value">{status ? runtimePhaseLabels[status.phase] : getDesktopBridge() ? '正在连接' : '浏览器预览'}</span>
        </div>
        <div className="settings-kv-row">
          <span className="settings-kv-key">本地探针完成次数</span>
          <span className="settings-kv-value">{status?.completedProbes ?? '—'}</span>
        </div>
        <div className="settings-kv-row">
          <span className="settings-kv-key">当前任务</span>
          <span className="settings-kv-value">{status?.probeRunning ? '探针运行中' : '空闲'}</span>
        </div>
        {status?.versions ? (
          <div className="settings-kv-row">
            <span className="settings-kv-key">版本</span>
            <span className="settings-kv-value is-muted">
              Electron {status.versions.electron} · Node {status.versions.node} · Pi {status.versions.pi}
            </span>
          </div>
        ) : null}
      </div>
    </section>
    <section aria-label="离线探针" className="settings-section">
      <h3 className="settings-section-title">离线探针</h3>
      <p className="settings-status-line">检查本地 Runtime、存储恢复与检查点。约需 2 秒，可在运行时最小化窗口。</p>
      <div className="settings-form-actions">
        <Button
          type="button"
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
  </>
)
