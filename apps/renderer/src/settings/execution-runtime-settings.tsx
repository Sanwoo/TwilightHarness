/** Execution and runtime settings hub using the single-column list/detail language of model settings. */

import type { ApprovalPolicy, PermissionPreset } from '@workspace/shared/tasks'
import { permissionPresets } from '@workspace/shared/tasks'
import type { LocalSnapshot } from '@workspace/shared/shell'

import { useState, type ReactElement, type ReactNode } from 'react'
import { PluginActivationError, PluginCatalogStatus, PluginSettings } from '../plugins/plugin-runtime.tsx'
import { AutomationApiSettingsPanel } from './automation-api-settings.tsx'
import { ExecutionSettings } from './execution-settings.tsx'
import { SettingsDetailBreadcrumb } from './settings-detail-breadcrumb.tsx'
import { SettingsListRow } from './settings-list-row.tsx'
import { SettingsPageHeader } from './settings-page-header.tsx'

type ExecutionView = 'home' | 'exec' | 'node' | 'api'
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
  return `${permissionLabels[preset]} · ${approvalLabels[approval]}`
}

const entries: readonly { view: ExecutionDetailView; name: string; summary: (snapshot: LocalSnapshot) => string }[] = [
  { view: 'exec', name: '执行设置', summary: (snapshot): string => executionSummary(snapshot) },
  { view: 'node', name: 'Node 程序调用', summary: (): string => '受管 Node 环境 · TypeScript 工具调用' },
  { view: 'api', name: '本机触发接口', summary: (): string => '仅本机 127.0.0.1 · Bearer token' },
]

const ExecutionHub = ({ snapshot, onOpen }: { snapshot: LocalSnapshot; onOpen: (view: ExecutionDetailView) => void }): ReactElement => (
  <div className="settings-column">
    <section aria-label="执行与运行" className="settings-view">
      <SettingsPageHeader title="执行与运行" />
      <div className="settings-list">
        {entries.map((entry) => (
          <SettingsListRow
            key={entry.view}
            onSelect={(): void => onOpen(entry.view)}
            content={
              <>
                <span className="settings-row-name">{entry.name}</span>
                <span className="settings-row-meta">{entry.summary(snapshot)}</span>
              </>
            }
          />
        ))}
      </div>
    </section>
  </div>
)

const ExecutionDetailFrame = ({ label, title, subtitle, onBack, children }: { label: string; title: string; subtitle?: string; onBack: () => void; children: ReactNode }): ReactElement => (
  <div className="settings-column">
    <section className="settings-view" aria-label={label}>
      <SettingsDetailBreadcrumb items={[{ label: '本机设置' }, { label: '执行与运行', onClick: onBack }, { label: title }]} />
      <header className="settings-view-head">
        <h2 className="settings-page-title">{title}</h2>
        {subtitle ? <p className="settings-page-subtitle">{subtitle}</p> : null}
      </header>
      {children}
    </section>
  </div>
)

/** Hub for execution policy, PTC settings and local trigger interface settings. */
export const ExecutionRuntimeSettings = ({ snapshot, busy }: { snapshot: LocalSnapshot; busy: boolean }): ReactElement => {
  const [view, setView] = useState<ExecutionView>('home')
  const home = (): void => setView('home')
  if (view === 'home') return <ExecutionHub snapshot={snapshot} onOpen={setView} />
  if (view === 'exec')
    return (
      <ExecutionDetailFrame label="执行设置" title="执行设置" onBack={home}>
        <ExecutionSettings snapshot={snapshot} busy={busy} />
      </ExecutionDetailFrame>
    )
  if (view === 'node')
    return (
      <ExecutionDetailFrame label="Node 程序调用" title="Node 程序调用" onBack={home}>
        <PluginCatalogStatus />
        <PluginActivationError pluginId="general" />
        <PluginSettings pluginId="general" settingId="ptc" />
      </ExecutionDetailFrame>
    )
  return (
    <ExecutionDetailFrame label="本机触发接口" title="本机触发接口" onBack={home}>
      <AutomationApiSettingsPanel scopeId={snapshot.scopeId} generation={snapshot.generation} />
    </ExecutionDetailFrame>
  )
}
