import type { BuiltinPluginBridge } from './builtin-plugin-types.ts'
import { BrowserSettings } from '../browser/browser-settings.tsx'
import { BrowserResultCard } from '../browser/browser-resource.tsx'
import { SkillSettingsPanel } from '../settings/skill-settings.tsx'
import { PtcSettingsPanel } from '../settings/ptc-settings.tsx'
import { PtcResultCard } from '../resources/ptc-result.tsx'
import { WebResultCard } from '../resources/web-result.tsx'
import type { ClientPluginContext } from './plugin-runtime.tsx'
import { JsonCard } from './builtin-result-views.tsx'
import { SkillCard, SkillsView } from '../skills/skill-results.tsx'
import { ParallelSetting } from '../settings/execution-settings.tsx'
import { WorkspaceFileCard } from '../resources/workspace-file-card.tsx'
import { TodoList } from '../execution/todo-list.tsx'
import type { TodoResult } from '@workspace/contracts'

/** The client gets namespaced UI slots and finite IPC operations, with no Node or script loader. */
export const activate = (context: ClientPluginContext): { dispose: () => void } => {
  const bridge = context.bridge as BuiltinPluginBridge
  const release = [
    context.registerSettings('browser', () => <BrowserSettings bridge={bridge} />),
    context.registerResult('browser', (value) => <BrowserResultCard value={value} />),
    context.registerSettings('skills', () => <SkillSettingsPanel bridge={bridge} />),
    context.registerSettings('parallel', () => <ParallelSetting bridge={bridge} />),
    context.registerSettings('ptc', () => <PtcSettingsPanel bridge={bridge} />),
    context.registerResource('skills', (value) => <SkillsView value={value} />),
    context.registerResult('web', (value) => <WebResultCard value={value} />),
    context.registerResult('json', (value) => <JsonCard value={value} />),
    context.registerResult('ptc', (value) => <PtcResultCard value={value} />),
    context.registerResult('skill', (value) => <SkillCard value={value} />),
    context.registerResult('workspace', (value) => <WorkspaceFileCard value={value} />),
    context.registerResult('todo', (value) => <TodoList todos={(value as TodoResult).todos} label="此次清单" />),
  ]
  return {
    dispose: (): void => {
      release.reverse().forEach((dispose) => dispose())
    },
  }
}
