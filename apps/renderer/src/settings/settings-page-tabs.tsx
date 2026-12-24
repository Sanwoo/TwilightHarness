/** Category tabs and their scoped settings panels for the settings page. */

import type { Preferences, RuntimeStatus, LocalSnapshot } from '@workspace/shared/shell'
import type { ReactElement } from 'react'
import { useRef } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@workspace/ui/components/tabs'
import { getDesktopBridge } from '../app/clients/settings.ts'
import { refreshLocalView } from '../app/local-state.ts'
import { ContentBoundary } from '../app/content-boundary.tsx'
import { PluginManagerPanel } from '../plugins/plugin-manager.tsx'
import { ExecutionRuntimeSettings } from './execution-runtime-settings.tsx'
import { LocalResourcesSettings } from './local-resources.tsx'
import { McpSettingsPanel } from './mcp-settings.tsx'
import { ModelSettings } from './model-settings.tsx'
import { NativeSettings } from './native-settings.tsx'
import { GeneralSettingsSections } from './settings-page-general.tsx'
import { useSettingsNavigationScroll } from './settings-page-state.ts'
import { WebSettingsPanel } from './web-settings.tsx'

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

/** Local projects, project details and speech input resources. */
const ResourcesSettingsTab = (): ReactElement => (
  <TabsContent value="resources">
    <ContentBoundary>
      <LocalResourcesSettings />
    </ContentBoundary>
  </TabsContent>
)

/** Execution policy, PTC, runtime resources and sandbox health. */
const ExecutionRuntimeSettingsTab = ({
  local,
  localError,
  status,
  error,
  readError,
  startProbe,
}: Pick<SettingsTabProps, 'local' | 'localError' | 'status' | 'error' | 'readError' | 'startProbe'>): ReactElement => (
  <TabsContent value="execution">
    <ContentBoundary>
      {local ? (
        <ExecutionRuntimeSettings snapshot={local} busy={false} status={status} error={error} readError={readError} startProbe={startProbe} />
      ) : (
        <SettingsLoadingNotice localError={localError} />
      )}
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

/** General preference tab. */
const GeneralSettingsTab = ({ props }: { props: SettingsTabProps }): ReactElement => (
  <TabsContent value="general">
    <ContentBoundary>
      <div className="settings-column">
        <GeneralSettingsSections preferences={props.preferences} hydrated={props.hydrated} saving={props.saving} preferenceError={props.preferenceError} updatePreferences={props.updatePreferences} />
      </div>
    </ContentBoundary>
  </TabsContent>
)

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
      <TabsList ref={navigation} variant={props.vertical ? 'default' : 'line'} className="settings-tabs" aria-label="设置分类">
        {props.categories.map(({ id, title }) => (
          <TabsTrigger key={id} value={id}>
            {title}
          </TabsTrigger>
        ))}
      </TabsList>
      <NativeSettingsTab />
      <ResourcesSettingsTab />
      <ExecutionRuntimeSettingsTab local={props.local} localError={props.localError} status={props.status} error={props.error} readError={props.readError} startProbe={props.startProbe} />
      <ModelsSettingsTab local={props.local} localError={props.localError} />
      <WebSettingsTab local={props.local} localError={props.localError} />
      <McpSettingsTab local={props.local} localError={props.localError} />
      <PluginsSettingsTab />
      <GeneralSettingsTab props={props} />
    </Tabs>
  )
}
