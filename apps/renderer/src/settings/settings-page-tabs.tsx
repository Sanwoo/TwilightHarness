/** Category tabs and their scoped settings panels for the settings page. */

import type { Preferences, RuntimeStatus, LocalSnapshot } from '@workspace/shared/shell'
import type { ReactElement } from 'react'
import { useRef, useState } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@workspace/ui/components/tabs'
import { getDesktopBridge } from '../app/clients/settings.ts'
import { refreshLocalView } from '../app/local-state.ts'
import { ContentBoundary } from '../app/content-boundary.tsx'
import { lazyContent } from '../app/lazy-content.tsx'
import { PluginManagerPanel } from '../plugins/plugin-manager.tsx'
import { RuntimeResourcesPanel } from '../workbench/resources/runtime-resources.tsx'
import { LocalResourcesSettings } from './local-resources.tsx'
import { McpSettingsPanel } from './mcp-settings.tsx'
import { ModelSettings } from './model-settings.tsx'
import { NativeSettings } from './native-settings.tsx'
import { SandboxPanel } from './sandbox-settings.tsx'
import { GeneralSettingsSections } from './settings-page-general.tsx'
import { useSettingsNavigationScroll } from './settings-page-state.ts'
import { WebSettingsPanel } from './web-settings.tsx'

const SpeechSettings = lazyContent(async () => ({ default: (await import('./speech-settings.tsx')).SpeechSettings }), '语音设置')

interface SettingsTabProps {
  categories: readonly { id: string; title: string }[]
  tab: string
  vertical: boolean
  onTabChange: (value: string) => void
  local: LocalSnapshot | null
  localError: string | null
  hydrated: boolean
  saving: boolean
  preferences: Preferences
  status: RuntimeStatus | null
  preferenceError: string | null
  error: string | null
  readError: string | null
  updatePreferences: (next: Preferences) => Promise<void>
  startProbe: () => Promise<void>
}

/** Workspace read fallback shared by scoped settings panels. */
const SettingsLoadingNotice = ({ localError }: { localError: string | null }): ReactElement =>
  !getDesktopBridge() ? (
    <p>在桌面应用中打开本机设置。</p>
  ) : localError ? (
    <p role="alert">
      {localError}
      <Button variant="link" onClick={() => void refreshLocalView()}>
        重试读取工作区
      </Button>
    </p>
  ) : (
    <p role="status">正在读取工作区…</p>
  )

/** Native permission settings tab. */
const NativeSettingsTab = (): ReactElement => (
  <TabsContent value="native">
    <ContentBoundary>
      <NativeSettings />
    </ContentBoundary>
  </TabsContent>
)

/** Local resources, speech and advanced runtime settings tab. */
const ResourcesSettingsTab = (): ReactElement => (
  <TabsContent value="resources" className="flex flex-col gap-6">
    <ContentBoundary>
      <LocalResourcesSettings />
      <SpeechSettings />
      <AdvancedRuntimeSettings />
    </ContentBoundary>
  </TabsContent>
)

/** Scoped models, web, MCP and plugin settings tabs. */
const ModelsSettingsTab = ({ local, localError }: { local: LocalSnapshot | null; localError: string | null }): ReactElement => (
  <TabsContent value="models">
    <ContentBoundary>{local ? <ModelSettings key={local.scopeId} snapshot={local} busy={false} /> : <SettingsLoadingNotice localError={localError} />}</ContentBoundary>
  </TabsContent>
)

const WebSettingsTab = ({ local, localError }: { local: LocalSnapshot | null; localError: string | null }): ReactElement => (
  <TabsContent value="web">
    <ContentBoundary>{local ? <WebSettingsPanel key={local.scopeId} scopeId={local.scopeId} generation={local.generation} /> : <SettingsLoadingNotice localError={localError} />}</ContentBoundary>
  </TabsContent>
)

const McpSettingsTab = ({ local, localError }: { local: LocalSnapshot | null; localError: string | null }): ReactElement => (
  <TabsContent value="mcp">
    <ContentBoundary>{local ? <McpSettingsPanel key={local.scopeId} scopeId={local.scopeId} generation={local.generation} /> : <SettingsLoadingNotice localError={localError} />}</ContentBoundary>
  </TabsContent>
)

const PluginsSettingsTab = (): ReactElement => (
  <TabsContent value="plugins">
    <ContentBoundary>
      <PluginManagerPanel />
    </ContentBoundary>
  </TabsContent>
)

/** General preference and runtime tab. */
const GeneralSettingsTab = ({ props }: { props: SettingsTabProps }): ReactElement => (
  <TabsContent value="general" className="flex flex-col gap-6">
    <ContentBoundary>
      <GeneralSettingsSections
        preferences={props.preferences}
        hydrated={props.hydrated}
        saving={props.saving}
        status={props.status}
        preferenceError={props.preferenceError}
        error={props.error}
        readError={props.readError}
        updatePreferences={props.updatePreferences}
        startProbe={props.startProbe}
      />
    </ContentBoundary>
  </TabsContent>
)

/** Retain initialized panels while collapsed; leaving the tab discards this visit's state. */
const AdvancedRuntimeSettings = (): ReactElement => {
  const [opened, setOpened] = useState(false)
  return (
    <details
      className="settings-section"
      onToggle={(event): void => {
        if (event.currentTarget.open) setOpened(true)
      }}
    >
      <summary className="cursor-pointer font-medium">高级：运行环境与沙箱</summary>
      {opened ? (
        <div className="mt-4 grid gap-6">
          <RuntimeResourcesPanel />
          <SandboxPanel />
        </div>
      ) : null}
    </details>
  )
}

/** Tabs shell with category navigation and one content panel per category. */
export const SettingsPageTabs = (props: SettingsTabProps): ReactElement => {
  const navigation = useRef<HTMLDivElement>(null)
  useSettingsNavigationScroll(navigation, props.tab, props.vertical)
  return (
    <Tabs
      key={JSON.stringify([props.local?.scopeId, props.local?.generation])}
      value={props.tab}
      orientation={props.vertical ? 'vertical' : 'horizontal'}
      onValueChange={props.onTabChange}
      className="settings-layout"
    >
      <TabsList ref={navigation} variant={props.vertical ? 'pill' : 'line'} className="settings-tabs" aria-label="设置分类">
        {props.categories.map(({ id, title }) => (
          <TabsTrigger key={id} value={id}>
            {title}
          </TabsTrigger>
        ))}
      </TabsList>
      <NativeSettingsTab />
      <ResourcesSettingsTab />
      <ModelsSettingsTab local={props.local} localError={props.localError} />
      <WebSettingsTab local={props.local} localError={props.localError} />
      <McpSettingsTab local={props.local} localError={props.localError} />
      <PluginsSettingsTab />
      <GeneralSettingsTab props={props} />
    </Tabs>
  )
}
