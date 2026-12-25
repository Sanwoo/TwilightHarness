/**
 * Module: renderer/plugins/plugin-manager-builtin
 * Responsibility: built-in capability detail view hosting the existing general plugin setting slots.
 * Boundary: presentation wrapper only; browser/skills settings keep their own controllers and main-process authority.
 */
import type { ReactElement } from 'react'
import { PluginActivationError, PluginSettings } from './plugin-runtime.tsx'
import { PluginViewHeader } from './plugin-manager-parts.tsx'
import { pluginBuiltinCatalog, type PluginBuiltinCapability } from './plugin-manager-model.ts'

/** Built-in capability page; activation errors stay visible even when the setting slot cannot mount. */
export const PluginManagerBuiltin = ({ capability, onBack }: { capability: PluginBuiltinCapability; onBack: () => void }): ReactElement => {
  const item = pluginBuiltinCatalog[capability]
  return (
    <section className="plugin-page plugin-page-narrow plugin-builtin" aria-label={`内置能力 ${item.title}`}>
      <PluginViewHeader title="内置能力" subtitle={`${item.title} · 由内置 general 插件提供`} onBack={onBack} />
      <div className="plugin-builtin-detail">
        <PluginActivationError pluginId="general" />
        <PluginSettings pluginId="general" settingId={capability} />
      </div>
    </section>
  )
}
