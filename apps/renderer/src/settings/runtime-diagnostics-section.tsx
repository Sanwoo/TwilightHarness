/** Runtime phase section shared by the execution and runtime settings view. */

import type { RuntimeStatus } from '@workspace/shared/shell'
import { Skeleton } from '@workspace/ui/components/skeleton'
import type { ReactElement } from 'react'
import { getDesktopBridge } from '../app/clients/settings.ts'
import { runtimePhaseLabels } from './runtime-status-labels.ts'

/** Runtime phase in the shared settings key/value language. */
export const RuntimeStatusSection = ({ status, readError }: { status: RuntimeStatus | null; readError: string | null }): ReactElement => (
  <section aria-label="Runtime 状态" className="settings-section">
    <h3 className="settings-section-title">运行状态</h3>
    <div className="settings-kv-list">
      <div className="settings-kv-row">
        <span className="settings-kv-key">运行状态</span>
        <div className="settings-kv-value">
          {status ? runtimePhaseLabels[status.phase] : getDesktopBridge() ? <Skeleton className="h-4 w-20" role="status" aria-busy="true" aria-label="正在连接 Runtime" /> : '浏览器预览'}
        </div>
      </div>
    </div>
    {readError || status?.error ? (
      <p role="alert" className="settings-status-line is-error">
        {readError ?? status?.error}
      </p>
    ) : null}
  </section>
)
