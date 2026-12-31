/**
 * Module: renderer/plugins/plugin-manager
 * Responsibility: plugin workspace shell composing directory, detail, add, built-in and diagnostics views.
 * Boundary: orchestration only; catalog/action hooks and main-process authority remain outside this module.
 */
import { useEffect, useRef, type ReactElement, type ReactNode } from 'react'
import { SettingsStatusLine } from '../settings/settings-feedback.tsx'
import { SettingsDetailBreadcrumb } from '../settings/settings-detail-breadcrumb.tsx'
import { PluginCatalogStatus } from './plugin-runtime.tsx'
import { PluginManagerAdd } from './plugin-manager-add.tsx'
import { PluginManagerBuiltin } from './plugin-manager-builtin.tsx'
import { PluginManagerDetail } from './plugin-manager-detail.tsx'
import { PluginManagerDirectory } from './plugin-manager-directory.tsx'
import { PluginManagerDiagnostics } from './plugin-manager-diagnostics.tsx'
import { PluginOperationStatus } from './plugin-manager-parts.tsx'
import { pluginRestartRequired, usePluginManagerController } from './plugin-manager-state.ts'
import { pluginRecordId } from './plugin-manager-model.ts'
import {
  usePluginBreadcrumbs,
  usePluginDirectoryState,
  usePluginWorkspaceCommands,
  usePluginWorkspaceNavigation,
  type PluginDirectoryState,
  type PluginWorkspaceCommands,
  type PluginWorkspaceNavigation,
} from './plugin-manager-workspace.ts'

type PluginController = ReturnType<typeof usePluginManagerController>

interface PluginPaneProps {
  controller: PluginController
  navigation: PluginWorkspaceNavigation
}

const WorkspaceStatus = ({ controller, scope }: { controller: PluginController; scope: string }): ReactElement | null => {
  const { catalog, actions } = controller
  const actionError = actions.errorView === scope ? actions.error : null
  const hasStatusContent = catalog.clients.loading || Boolean(catalog.clients.catalogError) || Boolean(catalog.readError) || Boolean(actionError)
  if (!hasStatusContent && !actions.activeOperation) return null
  return (
    <>
      {actions.activeOperation ? <PluginOperationStatus operationId={actions.activeOperation} onCancel={(operationId) => actions.cancel(operationId, scope)} /> : null}
      {hasStatusContent ? (
        <div className="plugin-status-region">
          <PluginCatalogStatus />
          {actionError || catalog.readError ? <SettingsStatusLine error>{actionError || catalog.readError}</SettingsStatusLine> : null}
        </div>
      ) : null}
    </>
  )
}

const DirectoryPane = ({ controller, navigation, directory }: PluginPaneProps & { directory: PluginDirectoryState }): ReactElement => {
  const { catalog, actions } = controller
  return (
    <PluginManagerDirectory
      view={catalog.view}
      activationErrors={catalog.clients.activationErrors}
      filter={directory.filter}
      query={directory.query}
      alphabetical={directory.alphabetical}
      installedExpanded={directory.installedExpanded}
      highlightId={navigation.highlightId}
      refreshing={catalog.clients.loading}
      busy={actions.disabled}
      loadFailed={catalog.readError !== null}
      onQueryChange={directory.setQuery}
      onFilterChange={directory.setFilter}
      onToggleSort={directory.toggleSort}
      onRefresh={catalog.refreshCatalog}
      onToggleInstalled={directory.toggleInstalled}
      onOpenPlugin={(record) => {
        navigation.setSelectedId(pluginRecordId(record))
        navigation.setView('plugin')
      }}
      onOpenBuiltin={(capability) => {
        navigation.setBuiltin(capability)
        navigation.setView('builtin')
      }}
      onOpenAdd={() => navigation.setView('add')}
      onOpenDiagnostics={() => navigation.setView('diagnostics')}
    />
  )
}

const DetailPane = ({ controller, navigation }: PluginPaneProps): ReactElement | null => {
  const { catalog, actions } = controller
  const { selectedRecord } = navigation
  if (!selectedRecord || !catalog.view) return null
  const recordId = pluginRecordId(selectedRecord)
  const activePlugin = catalog.view.active.find((entry) => entry.id === recordId)
  const scope = `plugin:${recordId}`
  return (
    <PluginManagerDetail
      record={selectedRecord}
      active={activePlugin}
      restartRequired={pluginRestartRequired(catalog.view, selectedRecord, activePlugin)}
      disabled={actions.disabled}
      onAction={(request) => actions.run(request, scope)}
      onUpdate={(record) => actions.update(record, scope)}
      onBack={navigation.backToDirectory}
      onRemoved={navigation.backToDirectory}
    />
  )
}

const AddPane = ({ controller, navigation, commands }: PluginPaneProps & { commands: PluginWorkspaceCommands }): ReactElement => (
  <PluginManagerAdd
    source={controller.actions.source}
    inspection={controller.actions.inspection}
    disabled={controller.actions.disabled}
    onSourceChange={commands.changeSource}
    onInspect={commands.inspectSource}
    onInstall={() => void commands.installFromInspection()}
    onBack={navigation.backToDirectory}
  />
)

const BuiltinPane = ({ navigation }: Pick<PluginPaneProps, 'navigation'>): ReactElement => <PluginManagerBuiltin capability={navigation.builtin} onBack={navigation.backToDirectory} />

const DiagnosticsPane = ({ controller, navigation }: PluginPaneProps): ReactElement => (
  <PluginManagerDiagnostics
    view={controller.catalog.view}
    activationErrors={controller.catalog.clients.activationErrors}
    activationLoading={controller.catalog.clients.loading}
    disabled={controller.actions.disabled}
    onRetryActivation={controller.catalog.clients.refresh}
    onRetryReceipt={(receipt) => controller.actions.retry(receipt, 'diagnostics')}
    onAction={(request) => {
      void controller.actions.run(request, 'diagnostics')
    }}
    onBack={navigation.backToDirectory}
  />
)

const PluginScroll = ({
  activeView,
  builtin,
  selectedId,
  children,
}: {
  activeView: PluginWorkspaceNavigation['activeView']
  builtin: PluginWorkspaceNavigation['builtin']
  selectedId: string | null
  children: ReactNode
}): ReactElement => {
  const scrollRef = useRef<HTMLDivElement>(null)
  const previousView = useRef<PluginWorkspaceNavigation['activeView'] | null>(null)
  useEffect(() => {
    const previous = previousView.current
    previousView.current = activeView
    scrollRef.current?.scrollTo({ top: 0 })
    if (previous === null || previous === activeView) return
    const frame = window.requestAnimationFrame(() => {
      scrollRef.current?.querySelector<HTMLElement>('[data-plugin-heading]')?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [activeView, builtin, selectedId])
  return (
    <div className="plugin-scroll" ref={scrollRef}>
      {children}
    </div>
  )
}

/** Plugin workspace shell for the top-level plugins route; owns only renderer view state and delegates authority to main. */
export const PluginManagerPanel = (): ReactElement => {
  const controller = usePluginManagerController()
  const navigation = usePluginWorkspaceNavigation(controller.catalog.view)
  const directory = usePluginDirectoryState()
  const commands = usePluginWorkspaceCommands({
    source: controller.actions.source,
    inspection: controller.actions.inspection,
    setSource: controller.actions.setSource,
    setInspection: controller.actions.setInspection,
    run: (request) => controller.actions.run(request, 'add'),
    resetDirectoryForInstall: directory.resetForInstall,
    showInstalledPlugin: navigation.showInstalledPlugin,
  })
  const breadcrumbItems = usePluginBreadcrumbs(navigation)
  const { activeView } = navigation
  const actionScope = activeView === 'plugin' && navigation.selectedId ? `plugin:${navigation.selectedId}` : activeView
  return (
    <div className="plugin-workspace">
      <SettingsDetailBreadcrumb items={breadcrumbItems} />
      <PluginScroll activeView={activeView} builtin={navigation.builtin} selectedId={navigation.selectedId}>
        <WorkspaceStatus controller={controller} scope={actionScope} />
        {activeView === 'directory' ? <DirectoryPane controller={controller} navigation={navigation} directory={directory} /> : null}
        {activeView === 'plugin' ? <DetailPane controller={controller} navigation={navigation} /> : null}
        {activeView === 'add' ? <AddPane controller={controller} navigation={navigation} commands={commands} /> : null}
        {activeView === 'builtin' ? <BuiltinPane navigation={navigation} /> : null}
        {activeView === 'diagnostics' ? <DiagnosticsPane controller={controller} navigation={navigation} /> : null}
      </PluginScroll>
    </div>
  )
}
