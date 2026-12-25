/** Offline desktop shell settings page with category navigation and runtime health diagnostics. */

import type { ReactElement } from 'react'
import { SidebarTrigger } from '@workspace/ui/components/sidebar'
import { useMediaQuery } from '@workspace/ui/hooks/use-media-query'
import { useSearchParams } from 'react-router'
import { ContentBoundary } from '../app/content-boundary.tsx'
import { useLocalView } from '../app/local-state.ts'
import { PluginManagerPanel } from '../plugins/plugin-manager.tsx'
import { usePreferences, usePreferencesReady } from './preferences.ts'
import { SettingsBreadcrumbProvider, SettingsPageBreadcrumb } from './settings-detail-breadcrumb.tsx'
import { SettingsPageTabs } from './settings-page-tabs.tsx'
import { useSettingsPageState } from './settings-page-state.ts'

const categories = [
  { id: 'native', title: '应用权限' },
  { id: 'resources', title: '本地资源' },
  { id: 'execution', title: '执行与运行' },
  { id: 'models', title: '模型' },
  { id: 'web', title: '网页检索' },
  { id: 'mcp', title: 'MCP 服务' },
  { id: 'plugins', title: '插件' },
  { id: 'general', title: '通用偏好' },
] as const

/** Render the offline desktop shell and its fixed Runtime health probe. */
export const SettingsPage = (): ReactElement => {
  const [params, setParams] = useSearchParams()
  const activeCategory = categories.find((category) => category.id === params.get('tab'))
  const tab = activeCategory?.id ?? 'resources'
  const local = useLocalView((state) => state.snapshot)
  const localError = useLocalView((state) => state.error)
  const preferences = usePreferences()
  const hydrated = usePreferencesReady()
  const vertical = useMediaQuery('(min-width: 1100px)')
  const categoryTitle = activeCategory?.title ?? '本地资源'
  const { saving, preferenceError, status, error, readError, updatePreferences, startProbe } = useSettingsPageState(tab)
  return (
    <SettingsBreadcrumbProvider>
      <div className={tab === 'plugins' ? 'settings-page plugin-settings-page' : 'settings-page'}>
        <header className="workspace-toolbar">
          <SidebarTrigger />
          <h1 className="sr-only">本机设置</h1>
          <SettingsPageBreadcrumb categoryTitle={categoryTitle} />
        </header>
        {tab === 'plugins' ? (
          <ContentBoundary label="插件">
            <PluginManagerPanel key={JSON.stringify([local?.scopeId, local?.generation])} />
          </ContentBoundary>
        ) : (
          <div className="settings-content">
            <SettingsPageTabs
              categories={categories}
              tab={tab}
              vertical={vertical}
              onTabChange={(value: string): void => void setParams({ tab: value }, { replace: true })}
              local={local}
              localError={localError}
              hydrated={hydrated}
              saving={saving}
              preferences={preferences}
              status={status}
              preferenceError={preferenceError}
              error={error}
              readError={readError}
              updatePreferences={updatePreferences}
              startProbe={startProbe}
            />
          </div>
        )}
      </div>
    </SettingsBreadcrumbProvider>
  )
}
