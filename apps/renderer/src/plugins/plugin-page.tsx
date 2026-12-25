/**
 * Module: renderer/plugins/plugin-page
 * Responsibility: top-level plugin route shell with workspace toolbar and scope-scoped plugin workspace.
 * Boundary: layout shell only; plugin data/actions stay in PluginManagerPanel and its hooks.
 */
import type { ReactElement } from 'react'
import { SidebarTrigger } from '@workspace/ui/components/sidebar'
import { ContentBoundary } from '../app/content-boundary.tsx'
import { useLocalView } from '../app/local-state.ts'
import { SettingsBreadcrumbProvider, SettingsPageBreadcrumb } from '../settings/settings-detail-breadcrumb.tsx'
import type { SettingsBreadcrumbItem } from '@workspace/ui/composites/settings-breadcrumb'
import { PluginManagerPanel } from './plugin-manager.tsx'

const pluginBreadcrumbFallback: readonly SettingsBreadcrumbItem[] = [{ label: '插件' }]

/** Render the standalone plugin workspace reached from the sidebar. */
export const PluginsPage = (): ReactElement => {
  const local = useLocalView((state) => state.snapshot)
  return (
    <SettingsBreadcrumbProvider>
      <div className="plugin-shell">
        <header className="workspace-toolbar">
          <SidebarTrigger />
          <h1 className="sr-only">插件</h1>
          <SettingsPageBreadcrumb categoryTitle="插件" fallback={pluginBreadcrumbFallback} />
        </header>
        <ContentBoundary label="插件">
          <PluginManagerPanel key={JSON.stringify([local?.scopeId, local?.generation])} />
        </ContentBoundary>
      </div>
    </SettingsBreadcrumbProvider>
  )
}
