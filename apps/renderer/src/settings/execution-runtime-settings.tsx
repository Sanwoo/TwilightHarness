/** Execution and runtime settings hub using the single-column list/detail language of model settings. */

import type { ApprovalPolicy, PermissionPreset } from '@workspace/shared/tasks'
import { permissionPresets } from '@workspace/shared/tasks'
import type { LocalSnapshot, RuntimeStatus } from '@workspace/shared/shell'

import { useState, type ReactElement, type ReactNode } from 'react'
import { PluginActivationError, PluginCatalogStatus, PluginSettings } from '../plugins/plugin-runtime.tsx'
import { RuntimeResourcesPanel } from '../workbench/resources/runtime-resources.tsx'
import { ExecutionSettings } from './execution-settings.tsx'
import { RuntimeProbeSection, RuntimeStatusSection } from './runtime-diagnostics-section.tsx'
import { runtimePhaseLabels } from './runtime-status-labels.ts'
import { SandboxPanel } from './sandbox-settings.tsx'
import { SettingsDetailBreadcrumb } from './settings-detail-breadcrumb.tsx'
import { SettingsListRow } from './settings-list-row.tsx'

type ExecutionView = 'home' | 'exec' | 'node' | 'runtime'
type ExecutionDetailView = Exclude<ExecutionView, 'home'>

const permissionLabels: Record<PermissionPreset, string> = {
  'read-only': '只读',
  'workspace-write': '工作区可写',
  'danger-full-access': '完全访问',
}

const approvalLabels: Record<ApprovalPolicy, string> = {
  ask: '需要时询问',
  never: '不询问，直接拒绝',
}

const executionSummary = (snapshot: LocalSnapshot): string => {
  const settings = snapshot.executionSettings.settings
  const preset = settings.permissionPreset ?? 'workspace-write'
  const approval = settings.approvalPolicy ?? permissionPresets[preset].approval
  return `${permissionLabels[preset]} · ${approvalLabels[approval]} · 最多 ${settings.maxActiveSubagents} 个并行子代理`
}

const entries: readonly { view: ExecutionDetailView; name: string; summary: (snapshot: LocalSnapshot, status: RuntimeStatus | null) => string }[] = [
  { view: 'exec', name: '执行设置', summary: (snapshot): string => executionSummary(snapshot) },
  { view: 'node', name: 'Node 程序调用', summary: (): string => '受限沙箱中的 TypeScript 执行' },
  {
    view: 'runtime',
    name: '运行环境',
    summary: (_, status): string => (status ? `${runtimePhaseLabels[status.phase]} · 内置运行环境与进程沙箱` : '内置运行环境、本地探针与进程沙箱'),
  },
]

const ExecutionHub = ({ snapshot, status, onOpen }: { snapshot: LocalSnapshot; status: RuntimeStatus | null; onOpen: (view: ExecutionDetailView) => void }): ReactElement => (
  <div className="settings-column">
    <div className="settings-view">
      <section aria-label="本机执行" className="settings-section">
        <h2 className="settings-section-title">本机执行</h2>
        <div className="settings-list">
          {entries.map((entry) => (
            <SettingsListRow
              key={entry.view}
              onSelect={(): void => onOpen(entry.view)}
              content={
                <>
                  <span className="settings-row-name">{entry.name}</span>
                  <span className="settings-row-meta">{entry.summary(snapshot, status)}</span>
                </>
              }
            />
          ))}
        </div>
      </section>
    </div>
  </div>
)

const ExecutionDetailFrame = ({ label, title, subtitle, onBack, children }: { label: string; title: string; subtitle: string; onBack: () => void; children: ReactNode }): ReactElement => (
  <div className="settings-column">
    <section className="settings-view" aria-label={label}>
      <SettingsDetailBreadcrumb items={[{ label: '本机设置' }, { label: '执行与运行', onClick: onBack }, { label: title }]} />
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
  <ExecutionDetailFrame
    label="运行环境"
    title="运行环境"
    subtitle={status ? `${runtimePhaseLabels[status.phase]} · 内置运行环境、本地探针与进程沙箱` : '内置运行环境、依赖、本地探针与进程沙箱'}
    onBack={onBack}
  >
    <RuntimeStatusSection status={status} />
    <RuntimeResourcesPanel runtimeStatus={status} />
    <RuntimeProbeSection status={status} error={error} readError={readError} startProbe={startProbe} />
    <SandboxPanel />
  </ExecutionDetailFrame>
)

/** Hub for execution policy, PTC settings and merged runtime/sandbox diagnostics. */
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
  if (view === 'home') return <ExecutionHub snapshot={snapshot} status={status} onOpen={setView} />
  if (view === 'exec')
    return (
      <ExecutionDetailFrame label="执行设置" title="执行设置" subtitle="适用于本机新任务与子代理；保存后用于后续启动，不中断正在执行的任务。" onBack={home}>
        <ExecutionSettings snapshot={snapshot} busy={busy} />
      </ExecutionDetailFrame>
    )
  if (view === 'node')
    return (
      <ExecutionDetailFrame label="Node 程序调用" title="Node 程序调用" subtitle="在隔离环境中运行模型生成的 TypeScript；无 require、模块加载或宿主进程访问。" onBack={home}>
        <PluginCatalogStatus />
        <PluginActivationError pluginId="general" />
        <PluginSettings pluginId="general" settingId="ptc" />
      </ExecutionDetailFrame>
    )
  return <RuntimeDetail status={status} error={error} readError={readError} startProbe={startProbe} onBack={home} />
}
