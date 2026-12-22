/** Execution and runtime settings hub using the single-column list/detail language of model settings. */

import type { LocalSnapshot, RuntimeStatus } from '@workspace/shared/shell'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useState, type ReactElement, type ReactNode } from 'react'
import { PluginActivationError, PluginCatalogStatus, PluginSettings } from '../plugins/plugin-runtime.tsx'
import { RuntimeResourcesPanel } from '../workbench/resources/runtime-resources.tsx'
import { ExecutionSettings } from './execution-settings.tsx'
import { RuntimeDiagnosticsSection } from './runtime-diagnostics-section.tsx'
import { runtimePhaseLabels } from './runtime-status-labels.ts'
import { SandboxPanel } from './sandbox-settings.tsx'

type ExecutionView = 'home' | 'exec' | 'node' | 'runtime' | 'sandbox'

const entries: readonly { view: Exclude<ExecutionView, 'home'>; name: string; meta: string }[] = [
  { view: 'exec', name: '执行设置', meta: '审批、并发与追问策略' },
  { view: 'node', name: 'Node 程序调用', meta: '内置 PTC 语法与资源限制' },
  { view: 'runtime', name: '运行环境', meta: '内置运行环境与本地探针' },
  { view: 'sandbox', name: '进程沙箱', meta: '平台沙箱与 shell 支持' },
]

const ExecutionBack = ({ onBack }: { onBack: () => void }): ReactElement => (
  <button type="button" className="settings-back" onClick={onBack}>
    <ChevronLeft aria-hidden="true" />
    <span>执行与运行</span>
  </button>
)

const ExecutionHub = ({ onOpen }: { onOpen: (view: Exclude<ExecutionView, 'home'>) => void }): ReactElement => (
  <div className="settings-column">
    <div className="settings-view">
      <section aria-label="本机执行" className="settings-section">
        <h2 className="settings-section-title">本机执行</h2>
        <div className="settings-list">
          {entries.map((entry) => (
            <button key={entry.view} type="button" className="settings-list-row" onClick={(): void => onOpen(entry.view)}>
              <span className="settings-row-copy">
                <span className="settings-row-name">{entry.name}</span>
                <span className="settings-row-meta">{entry.meta}</span>
              </span>
              <ChevronRight aria-hidden="true" className="settings-row-chevron" />
            </button>
          ))}
        </div>
      </section>
    </div>
  </div>
)

const ExecutionDetailFrame = ({ label, title, subtitle, onBack, children }: { label: string; title: string; subtitle: string; onBack: () => void; children: ReactNode }): ReactElement => (
  <div className="settings-column">
    <section className="settings-view" aria-label={label}>
      <ExecutionBack onBack={onBack} />
      <header className="settings-view-head">
        <h2 className="settings-page-title">{title}</h2>
        <p className="settings-page-subtitle">{subtitle}</p>
      </header>
      {children}
    </section>
  </div>
)

const RuntimeDetail = ({
  status,
  error,
  readError,
  startProbe,
  onBack,
}: {
  status: RuntimeStatus | null
  error: string | null
  readError: string | null
  startProbe: () => Promise<void>
  onBack: () => void
}): ReactElement => (
  <ExecutionDetailFrame label="运行环境" title="运行环境" subtitle={status ? `${runtimePhaseLabels[status.phase]} · 内置运行环境与本地探针` : '内置运行环境、依赖与本地探针'} onBack={onBack}>
    <RuntimeDiagnosticsSection status={status} error={error} readError={readError} startProbe={startProbe} />
    <RuntimeResourcesPanel />
  </ExecutionDetailFrame>
)

/** Hub for execution policy, PTC, runtime health and sandbox diagnostics. */
export const ExecutionRuntimeSettings = ({
  snapshot,
  busy,
  status,
  error,
  readError,
  startProbe,
}: {
  snapshot: LocalSnapshot
  busy: boolean
  status: RuntimeStatus | null
  error: string | null
  readError: string | null
  startProbe: () => Promise<void>
}): ReactElement => {
  const [view, setView] = useState<ExecutionView>('home')
  const home = (): void => setView('home')
  if (view === 'home') return <ExecutionHub onOpen={setView} />
  if (view === 'exec')
    return (
      <ExecutionDetailFrame label="执行设置" title="执行设置" subtitle="适用于本机新任务与子代理" onBack={home}>
        <ExecutionSettings snapshot={snapshot} busy={busy} />
      </ExecutionDetailFrame>
    )
  if (view === 'node')
    return (
      <ExecutionDetailFrame label="Node 程序调用" title="Node 程序调用" subtitle="在受限沙箱中运行模型生成的 TypeScript" onBack={home}>
        <PluginCatalogStatus />
        <PluginActivationError pluginId="general" />
        <PluginSettings pluginId="general" settingId="ptc" />
      </ExecutionDetailFrame>
    )
  if (view === 'runtime') return <RuntimeDetail status={status} error={error} readError={readError} startProbe={startProbe} onBack={home} />
  return (
    <ExecutionDetailFrame label="进程沙箱" title="进程沙箱" subtitle="平台沙箱、shell 与 PTY 支持状态" onBack={home}>
      <SandboxPanel />
    </ExecutionDetailFrame>
  )
}
