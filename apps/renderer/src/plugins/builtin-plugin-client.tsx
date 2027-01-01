import { parseDto } from '@workspace/shared/common'
import { WorkspaceToolResultSchema } from '@workspace/shared/resources'
import type { ReactElement } from 'react'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { BrowserResultCard } from '../workbench/resources/browser-result.tsx'
import { PlainCodeBlock } from '../workbench/markdown/code-block-view.tsx'
import { TodoList } from '../workbench/execution/todo-list.tsx'
import { PtcResultCard } from '../workbench/resources/ptc-result.tsx'
import { WebResultCard } from '../workbench/resources/web-result.tsx'
import { WorkspaceFileCard } from '../workbench/resources/workspace-file-card.tsx'
import { lazyContent } from '../app/lazy-content.tsx'
import { SettingsRowSkeleton } from '../settings/settings-feedback.tsx'
import type { BuiltinPluginBridge, BuiltinResourceResults, BuiltinResultTypes } from './builtin-plugin-types.ts'
import type { ClientPluginContext } from './plugin-runtime.tsx'

const BrowserSettings = lazyContent(async () => ({ default: (await import('../settings/browser-settings.tsx')).BrowserSettings }), '浏览器设置', {
  fallback: (
    <section aria-label="浏览器设置" className="settings-section">
      <SettingsRowSkeleton label="正在读取浏览器设置…" rows={1} variant="switch" />
    </section>
  ),
})
const PtcSettingsPanel = lazyContent(async () => ({ default: (await import('../settings/ptc-settings.tsx')).PtcSettingsPanel }), 'PTC 设置', {
  fallback: (
    <>
      <section aria-label="调用设置" className="settings-section">
        <SettingsRowSkeleton label="正在读取 Node 程序设置…" rows={1} variant="control" />
      </section>
      <div className="settings-form-actions is-end" aria-hidden="true">
        <Skeleton className="h-9 w-16" />
      </div>
    </>
  ),
})
const SkillSettingsPanel = lazyContent(async () => ({ default: (await import('../settings/skill-settings.tsx')).SkillSettingsPanel }), '技能设置', {
  fallback: (
    <section aria-label="Skills 设置" className="settings-section">
      <SettingsRowSkeleton label="正在读取技能设置…" rows={2} />
    </section>
  ),
})
const SkillCard = lazyContent(async () => ({ default: (await import('./skill-results.tsx')).SkillCard }), '技能结果')
const SkillsView = lazyContent(async () => ({ default: (await import('./skill-results.tsx')).SkillsView }), '技能资源')

/** The client gets namespaced UI slots and finite IPC operations, with no Node or script loader. */
export const activate = (context: ClientPluginContext): { dispose: () => void } => {
  const bridge = context.bridge as BuiltinPluginBridge
  const registerResult = <Id extends keyof BuiltinResultTypes>(id: Id, render: (value: BuiltinResultTypes[Id]) => ReactElement): (() => void) =>
    context.registerResult(id, (value) => render((id === 'workspace' ? parseDto(WorkspaceToolResultSchema, value) : value) as BuiltinResultTypes[Id]))
  const release = [
    context.registerSettings('browser', () => <BrowserSettings bridge={bridge} />),
    registerResult('browser', (value) => <BrowserResultCard value={value} />),
    context.registerSettings('skills', () => <SkillSettingsPanel bridge={bridge} />),
    context.registerSettings('ptc', () => <PtcSettingsPanel bridge={bridge} />),
    context.registerResource('skills', (value) => <SkillsView value={value as BuiltinResourceResults['skills']} />),
    registerResult('web', (value) => <WebResultCard value={value} />),
    registerResult('json', (value) => <PlainCodeBlock text={JSON.stringify(value, null, 2) ?? ''} className="max-h-80 overflow-y-auto" />),
    registerResult('ptc', (value) => <PtcResultCard value={value} />),
    registerResult('skill', (value) => <SkillCard value={value} />),
    registerResult('workspace', (value) => <WorkspaceFileCard value={value} />),
    registerResult('todo', (value) => <TodoList todos={value.todos} label="此次清单" />),
  ]
  return {
    dispose: (): void => {
      release.reverse().forEach((dispose) => dispose())
    },
  }
}
