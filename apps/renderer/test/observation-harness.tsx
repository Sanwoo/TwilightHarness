import { defaultWebSearchConfig, type TeamView, type WebSettings, type ResourceContent } from '@workspace/contracts'
import { WebSettingsPanel } from '../src/settings/web-settings.tsx'
import { AgentTeam } from '../src/execution/agent-team.tsx'
import { FileResource } from '../src/resources/file-resource.tsx'
import { act, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { ActivitySummary, BrowserView, DesktopBridge, JobListRequest, LocalNotice, ResourceList, SubagentDirectory, SubagentDirectoryRequest, WorkbenchSnapshot } from '@workspace/contracts'
import { acceptBackgroundNotice, refreshBackgroundActivity, useBackgroundActivity } from '../src/hooks/background-activity.ts'
import { useSubagentDirectory } from '../src/sessions/use-subagent-directory.ts'
import { DraftFeedback } from '../src/conversation/draft-feedback.tsx'
import { useVisiblePolling } from '../src/hooks/use-visible-polling.ts'
import { JobsPanel } from '../src/jobs/jobs-panel.tsx'
import { WorkflowsPanel } from '../src/workflows/workflows-panel.tsx'
import { BrowserResource } from '../src/browser/browser-resource.tsx'
import { useSessionObserver } from '../src/sessions/session-observer.ts'
import { useResourceCatalog } from '../src/resources/resource-catalog.ts'
import { useWorkbench, clearWorkbench } from '../src/app/workbench-state.ts'
import { localQueries } from '../src/app/query-client.ts'
import { useLocalView } from '../src/app/local-state.ts'

const check = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(message)
}
const delay = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds))
const settle = async (operation: () => void = () => {}): Promise<void> => {
  await act(async () => {
    operation()
    await delay(0)
  })
  // Effects start the IPC read at the first commit; Query then posts its observer update.
  await act(async () => {
    await delay(0)
  })
}
const deferred = <T,>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void } => {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept
    reject = fail
  })
  return { promise, resolve, reject }
}

/** Real hooks and panels; only the asynchronous preload boundary is controlled. Runs in an isolated Electron iframe. */
export const runObservationChecks = async (): Promise<string[]> => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const passed: string[] = []
  const notices = new Set<(notice: LocalNotice) => void>()
  const visibility = new Set<(visible: boolean) => void>()
  let localSubscriptions = 0
  let hostVisible = true
  let jobsReads = 0
  let workflowReads = 0
  let summaryReads = 0
  let summary: ActivitySummary = { jobs: { count: 0, active: 0 }, workflows: { count: 1, active: 0 } }
  const browserRequests: { owner?: string; response: ReturnType<typeof deferred<BrowserView>> }[] = []
  const catalogRequests: ReturnType<typeof deferred<ResourceList>>[] = []
  let deferSummaries = false
  const summaryRequests: { input: JobListRequest; response: ReturnType<typeof deferred<ActivitySummary>> }[] = []
  const directoryRequests: { input: SubagentDirectoryRequest; response: ReturnType<typeof deferred<SubagentDirectory>> }[] = []
  const teamNotices = new Set<() => void>()
  const teamReads: ReturnType<typeof deferred<TeamView>>[] = []
  const webReads: ReturnType<typeof deferred<WebSettings>>[] = []
  const webSaves: Parameters<DesktopBridge['saveWebSettings']>[0][] = []
  const fileReads: { id?: string; response: ReturnType<typeof deferred<ResourceContent>> }[] = []
  const cancelledFiles = new Set<string>()
  const bridge = {
    getTeam: () => {
      const response = deferred<TeamView>()
      teamReads.push(response)
      return response.promise
    },
    onTeamChanged: (listener) => {
      teamNotices.add(listener)
      return () => {
        teamNotices.delete(listener)
      }
    },
    getWebSettings: () => {
      const response = deferred<WebSettings>()
      webReads.push(response)
      return response.promise
    },
    saveWebSettings: async (input) => {
      webSaves.push(input)
      return { revision: 3, config: input.config, hasKey: true, ready: true, reason: null, persistence: 'protected', protectedStorage: true }
    },
    readResource: (input) => {
      const response = deferred<ResourceContent>()
      fileReads.push({ id: input.requestId, response })
      return response.promise
    },
    cancelResourceRead: async (input) => {
      cancelledFiles.add(input.requestId)
      return { cancelled: true }
    },

    onPluginsChanged: () => () => {},
    listResources: () => {
      const response = deferred<ResourceList>()
      catalogRequests.push(response)
      return response.promise
    },
    getWindowVisible: async () => hostVisible,
    onWindowVisibility: (listener) => {
      visibility.add(listener)
      return () => {
        visibility.delete(listener)
      }
    },
    onLocalChange: (listener) => {
      localSubscriptions++
      notices.add(listener)
      return () => {
        notices.delete(listener)
      }
    },
    onModelCatalogChange: () => () => {},
    // Subscription ownership does not require bootstrapping another profile in the test root.
    getProfile: async () => {
      throw new Error('Isolated observation root')
    },
    getActivitySummary: async (input) => {
      summaryReads++
      if (deferSummaries) {
        const response = deferred<ActivitySummary>()
        summaryRequests.push({ input, response })
        return response.promise
      }
      return summary
    },
    getSubagents: (input) => {
      const response = deferred<SubagentDirectory>()
      directoryRequests.push({ input, response })
      return response.promise
    },
    getJobs: async () => {
      jobsReads++
      return { live: [], history: [] }
    },
    getWorkflows: async () => {
      workflowReads++
      return []
    },
    getBrowserView: (input) => {
      const response = deferred<BrowserView>()
      browserRequests.push({ owner: input.owner, response })
      return response.promise
    },
  } satisfies Partial<DesktopBridge>
  Object.defineProperty(window, 'harness', { value: bridge, configurable: true })
  const show = (visible: boolean): void => {
    hostVisible = visible
    visibility.forEach((listener) => listener(visible))
  }
  const input = { scopeId: 'observation-scope', generation: 'generation-a', projectId: 'project-a', conversationId: 'conversation-a' }
  const scope = { ...input, taskId: 'task-a' }
  const directoryInput = { ...scope, taskVersion: 1 }
  const Activity = ({ request = input }: { request?: JobListRequest }): ReactElement => {
    const result = useBackgroundActivity(request)
    return (
      <div>
        <span>Jobs:{result.summary?.jobs.count ?? 'loading'}</span>
        <span role="alert">{result.error}</span>
        <button onClick={refreshBackgroundActivity}>Retry activity</button>
      </div>
    )
  }
  const Directory = ({ request = directoryInput, enabled = true }: { request?: SubagentDirectoryRequest; enabled?: boolean }): ReactElement => {
    const result = useSubagentDirectory(request, enabled)
    return (
      <div>
        <span>{result.rows.map((row) => row.title).join(',')}</span>
        <span role="alert">{result.error}</span>
        <button onClick={result.refresh}>Retry directory</button>
      </div>
    )
  }
  const parentSnapshot = (revision: number): WorkbenchSnapshot => ({
    scopeId: input.scopeId,
    generation: input.generation,
    revision,
    connected: true,
    sessions: { revision: 1, sort: 'recent', entries: [] },
    projects: [],
    projectAccess: { [input.projectId]: 'a'.repeat(64) },
    control: null,
    localTasks: [{ taskId: scope.taskId, projectId: input.projectId, version: 1, revision, sequence: revision, phase: 'running', owner: 'owner' }],
  })
  const children = (title: string): SubagentDirectory => [
    {
      id: 'child',
      attempt: 1,
      role: 'agent',
      title,
      phase: 'completed',
      dependencies: [],
      required: true,
      attempts: [1],
      elapsedMs: null,
      usage: null,
      usageKind: 'fake-placeholder',
      capability: { history: true, continuable: false, reason: '', parentAttempt: 1, revision: 1 },
    },
  ]
  const requests: { key: string; response: ReturnType<typeof deferred<string>> }[] = []
  const accepted: string[] = []
  const failures: string[] = []
  const Poll = ({ query, interval = null, enabled = true }: { query: string; interval?: number | null; enabled?: boolean }): null => {
    useVisiblePolling(
      query,
      interval,
      () => {
        const response = deferred<string>()
        requests.push({ key: query, response })
        return response.promise
      },
      (value) => {
        accepted.push(value)
      },
      (error) => {
        failures.push(String(error))
      },
      enabled,
    )
    return null
  }
  const Panels = (): ReactElement => {
    useSessionObserver()
    return (
      <>
        <JobsPanel input={input} />
        <WorkflowsPanel input={input} />
      </>
    )
  }
  const Catalog = ({ enabled = true }: { enabled?: boolean }): ReactElement => {
    const result = useResourceCatalog(scope, enabled)
    return (
      <div>
        <span>{result.items.map((item) => item.title).join(',')}</span>
        <span role="alert">{result.error}</span>
        <button onClick={result.refresh}>Retry catalog</button>
      </div>
    )
  }
  const catalog = (title: string): ResourceList => [{ title, resource: { kind: 'native', id: 'applications' } }]
  const browserView = (title: string): BrowserView => ({
    available: true,
    actionState: 'settled',
    paused: false,
    busy: false,
    reason: '',
    tabs: [{ page: 'page-a', observation: 1, title, url: 'https://example.test', active: true }],
    downloads: [],
    screenshots: [],
  })
  try {
    await settle(() => root.render(<Poll query="idle" enabled={false} />))
    check(requests.length === 0, 'Disabled panel must not read')
    await settle(() => root.render(<Poll query="idle" />))
    check(requests.length === 1, 'interval=null must read once on opening')
    await settle(() => requests[0]!.response.resolve('idle-result'))
    await act(async () => {
      await delay(100)
    })
    check(requests.length === 1 && accepted.join() === 'idle-result', 'Idle panel must not schedule another read')
    passed.push('disabled/idle initial read')

    await settle(() => root.render(<Poll query="old" interval={20} />))
    await act(async () => {
      await delay(60)
    })
    check(requests.length === 2, 'Polling must not overlap an unresolved read')
    await settle(() => root.render(<Poll query="new" interval={20} />))
    check(requests.length === 2, 'New key must wait for the previous in-flight read')
    await settle(() => requests[1]!.response.resolve('stale-old'))
    check(!accepted.includes('stale-old') && requests[2]?.key === 'new', 'Old-key result must be isolated while new key is read')
    await settle(() => requests[2]!.response.resolve('current'))
    await act(async () => {
      await delay(40)
    })
    check(requests.length === 4, 'Active polling must resume after completion')
    await settle(() => show(false))
    await settle(() => requests[3]!.response.reject(new Error('hidden-stale')))
    await act(async () => {
      await delay(60)
    })
    check(requests.length === 4 && failures.length === 0, 'Hidden window must suppress late errors and scheduled reads')
    await settle(() => show(true))
    check(requests.length === 5, 'Restoring visibility must immediately read')
    await settle(() => root.render(null))
    await settle(() => requests[4]!.response.resolve('unmounted'))
    check(!accepted.includes('unmounted'), 'Unmounted hook must ignore a late response')
    passed.push('serial active polling, key isolation, hidden restore, unmount isolation')

    await settle(() => root.render(<Panels />))
    check(localSubscriptions === 1 && notices.size === 1, 'Observer and both panels must own only one local-change subscription')
    check(jobsReads === 0 && workflowReads === 0, 'Collapsed panels must not read directories')
    await settle(() => {
      container.querySelectorAll('details').forEach((panel) => {
        panel.open = true
        panel.dispatchEvent(new Event('toggle'))
      })
    })
    check(jobsReads === 1 && workflowReads === 1, `Opening idle Jobs and Workflows must each read once (jobs=${jobsReads}, workflows=${workflowReads}, summaries=${summaryReads})`)
    await act(async () => {
      await delay(900)
    })
    check(jobsReads === 1 && workflowReads === 1, 'Idle panels must not poll')
    const refresh = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('刷新 Workflow'))
    check(!!refresh, 'Workflow must offer manual refresh')
    await settle(() => refresh!.click())
    check(workflowReads === 2, 'Workflow manual refresh must trigger one read')
    await settle(() => {
      summary = { jobs: { count: 1, active: 1 }, workflows: { count: 1, active: 1 } }
      notices.forEach((listener) => listener({ ...input, version: 1, domain: 'jobs' }))
    })
    const activeReads = { jobs: jobsReads, workflows: workflowReads }
    await act(async () => {
      await delay(900)
    })
    check(jobsReads > activeReads.jobs && workflowReads > activeReads.workflows, 'Forwarded activity notice must enable polling in both panels')
    await settle(() => show(false))
    const hiddenReads = { jobs: jobsReads, workflows: workflowReads, summary: summaryReads }
    await settle(() => notices.forEach((listener) => listener({ ...input, version: 1, domain: 'workflows' })))
    await act(async () => {
      await delay(900)
    })
    check(jobsReads === hiddenReads.jobs && workflowReads === hiddenReads.workflows && summaryReads === hiddenReads.summary, 'Hidden panels must defer activity and directory reads')
    await settle(() => show(true))
    check(jobsReads > hiddenReads.jobs && workflowReads > hiddenReads.workflows, 'Visible panels must resume their directory reads')
    check(localSubscriptions === 1, 'Activity changes and visibility must not resubscribe to local changes')
    await settle(() => root.render(null))
    check(notices.size === 0, 'Observer unmount must release the sole local-change subscription')
    passed.push('real panels idle/active/manual refresh, hidden restore, unique observer subscription')

    await settle(() => root.render(<BrowserResource scope={scope} visible owner="owner-a" />))
    await settle(() => browserRequests[0]!.response.resolve(browserView('Owner A private tab')))
    check(container.textContent!.includes('Owner A private tab'), 'Browser fixture must display the initial owner view')
    await settle(() => root.render(<BrowserResource scope={scope} visible owner="owner-b" />))
    check(!container.textContent!.includes('Owner A private tab'), 'Changing owner must immediately hide the retained view')
    check(browserRequests[1]?.owner === 'owner-b', 'Owner change must read the new owner')
    await settle(() => useLocalView.setState({ projectAccess: { [input.projectId]: 'revoked' } }))
    check(browserRequests.length === 2, 'Authorization change must not overlap the owner read')
    await settle(() => browserRequests[1]!.response.resolve(browserView('Stale authorized view')))
    check(!container.textContent!.includes('Stale authorized view'), 'Late pre-revocation view must not appear')
    check(browserRequests.length === 3, 'Authorization change must trigger a new read after the old request settles')
    await settle(() => browserRequests[2]!.response.resolve(browserView('Current access view')))
    check(container.textContent!.includes('Current access view'), 'Current authorization result must be shown')
    await settle(() => useLocalView.setState({ projectAccess: { [input.projectId]: 'revoked-again' } }))
    check(!container.textContent!.includes('Current access view'), 'Authorization change must hide already-resolved data immediately')
    await settle(() => browserRequests[3]!.response.reject(new Error('Access denied')))
    check(container.querySelector('[role="alert"]') !== null, 'Current authorization error must remain observable')
    passed.push('browser owner/access keys, retained-data invalidation, stale authorization isolation')
    await settle(() =>
      root.render(
        <>
          <Catalog />
          <Catalog />
        </>,
      ),
    )
    check(catalogRequests.length === 1, 'Resource subscribers must share an in-flight read')
    await settle(() => catalogRequests[0]!.resolve(catalog('Initial catalog')))
    await settle()
    check(container.textContent!.includes('Initial catalog'), 'Resource result must render')
    await settle(() => useWorkbench.setState({ catalogRevisions: { [scope.taskId]: 'revision-2' } }))
    check(catalogRequests.length === 2 && container.textContent!.includes('Initial catalog'), 'Revision refresh must keep readable rows and deduplicate reads')
    await settle(() => useLocalView.setState({ projectAccess: { [scope.projectId]: 'catalog-revoked' } }))
    check(!container.textContent!.includes('Initial catalog'), 'Revoking resource access must hide retained rows immediately')
    await settle(() => catalogRequests[1]!.resolve(catalog('Stale catalog')))
    await settle()
    check(!container.textContent!.includes('Stale catalog'), 'Late pre-revocation catalog must never render')
    check(catalogRequests.length === 3, 'Changed authority must read a new catalog')
    await settle(() => catalogRequests[2]!.reject(new Error('Access denied')))
    await settle()
    check(container.textContent!.includes('资源目录读取失败'), 'Catalog failures must be observable without an automatic retry')
    check(catalogRequests.length === 3, 'Catalog failures must not retry automatically')
    await settle(() => (container.querySelector('button') as HTMLButtonElement).click())
    check(catalogRequests.length === 4, 'Manual refresh must retry the failed catalog')
    await settle(() => root.render(<Catalog enabled={false} />))
    await settle(() => catalogRequests[3]!.resolve(catalog('Hidden catalog')))
    await settle()
    check(!container.textContent!.includes('Hidden catalog'), 'Hidden resource pane must ignore a late response')
    await settle(() => root.render(<Catalog />))
    check(catalogRequests.length === 5, 'Reopening a resource pane must refresh')
    await settle(() => catalogRequests[4]!.resolve(catalog('Restored catalog')))
    await settle()
    check(container.textContent!.includes('Restored catalog'), 'Reopened pane must display current rows')
    await settle(() => root.render(null))
    clearWorkbench()
    check(localQueries.getQueryCache().getAll().length === 0, 'Profile cleanup must erase cached queries')
    passed.push('resource query deduplication, revision retention, permission isolation, explicit retry and hidden restore')

    deferSummaries = true
    await settle(() =>
      root.render(
        <>
          <Activity />
          <Activity />
        </>,
      ),
    )
    check(summaryRequests.length === 1, 'Activity subscribers must share one in-flight IPC read')
    await settle(() => {
      acceptBackgroundNotice({ ...input, version: 1, domain: 'jobs' })
      acceptBackgroundNotice({ ...input, version: 1, domain: 'workflows' })
    })
    check(summaryRequests.length === 1, 'Notices must not overlap the active activity read')
    await settle(() => summaryRequests[0]!.response.resolve(summary))
    check(summaryRequests.length === 2, 'Multiple pending notices must coalesce into one follow-up read')
    await settle(() => summaryRequests[1]!.response.resolve({ ...summary, jobs: { count: 2, active: 0 } }))
    await settle()
    check(container.textContent!.includes('Jobs:2'), 'The latest shared summary must render')
    await settle(() => show(false))
    await settle(() => acceptBackgroundNotice({ ...input, version: 1, domain: 'jobs' }))
    check(summaryRequests.length === 2, 'Hidden activity queries must defer their invalidation')
    await settle(() => show(true))
    check(summaryRequests.length === 3, 'Restoring visibility must re-read the shared summary')
    await settle(() => root.render(<Activity request={{ ...input, generation: 'generation-b' }} />))
    check(summaryRequests.length === 4 && !container.textContent!.includes('Jobs:2'), 'A new generation cannot inherit an old summary')
    await settle(() => summaryRequests[2]!.response.resolve({ ...summary, jobs: { count: 99, active: 0 } }))
    await settle()
    check(!container.textContent!.includes('Jobs:99'), 'A late old-generation summary must not publish')
    await settle(() => summaryRequests[3]!.response.reject(new Error('Unavailable')))
    await settle()
    check(container.textContent!.includes('后台活动状态读取失败') && summaryRequests.length === 4, 'Activity errors must remain explicit without automatic retries')
    await settle(() => (container.querySelector('button') as HTMLButtonElement).click())
    check(summaryRequests.length === 5, 'Activity manual refresh must retry the failed query')
    await settle(() => summaryRequests[4]!.response.resolve(summary))
    await settle(() => refreshBackgroundActivity())
    check(summaryRequests.length === 6, 'Activity refresh must start a new settled query')
    await settle(() => root.render(null))
    clearWorkbench()
    await settle(() => summaryRequests[5]!.response.resolve(summary))
    check(localQueries.getQueryCache().getAll().length === 0, 'Late activity replies cannot repopulate a cleared Profile')
    deferSummaries = false
    passed.push('activity query deduplication, coalesced notices, hidden restore, generation isolation, explicit retry and cleanup')

    await settle(() => useWorkbench.setState({ snapshot: parentSnapshot(1) }))
    await settle(() =>
      root.render(
        <>
          <Directory />
          <Directory />
        </>,
      ),
    )
    check(directoryRequests.length === 1, 'Directory subscribers must share one read')
    await settle(() => useWorkbench.setState({ snapshot: parentSnapshot(2) }))
    check(directoryRequests.length === 1, 'A normal parent revision must wait for the active directory read')
    await settle(() => directoryRequests[0]!.response.resolve(children('Obsolete children')))
    check(directoryRequests.length === 2 && !container.textContent!.includes('Obsolete children'), 'An obsolete parent revision must be discarded and re-read')
    await settle(() => directoryRequests[1]!.response.resolve(children('Current children')))
    await settle()
    check(container.textContent!.includes('Current children'), 'Current child history must render')
    await settle(() => useWorkbench.setState({ snapshot: parentSnapshot(3) }))
    check(directoryRequests.length === 3 && container.textContent!.includes('Current children'), 'Normal revisions must retain readable child history')
    await settle(() => useWorkbench.setState({ snapshot: { ...parentSnapshot(3), revision: 4 } }))
    check(directoryRequests.length === 3, 'Unrelated snapshot revisions must not trigger a directory read')
    await settle(() => useWorkbench.setState({ snapshot: { ...parentSnapshot(3), projectAccess: { [input.projectId]: 'b'.repeat(64) } } }))
    check(directoryRequests.length === 4 && !container.textContent!.includes('Current children'), 'Authority changes must immediately hide retained child history')
    await settle(() => directoryRequests[2]!.response.resolve(children('Stale authorized children')))
    await settle(() => directoryRequests[3]!.response.reject(new Error('Access denied')))
    await settle()
    check(!container.textContent!.includes('Stale authorized children') && container.textContent!.includes('子代理目录不可用'), 'Stale directory replies must remain isolated and errors observable')
    check(directoryRequests.length === 4, 'Directory failures must not retry automatically')
    await settle(() => (container.querySelector('button') as HTMLButtonElement).click())
    check(directoryRequests.length === 5, 'Directory manual refresh must retry')
    await settle(() => directoryRequests[4]!.response.resolve(children('Retried children')))
    await settle()
    await settle(() => (container.querySelector('button') as HTMLButtonElement).click())
    await settle(() => root.render(<Directory enabled={false} />))
    await settle(() => directoryRequests[5]!.response.resolve(children('Hidden children')))
    check(!container.textContent!.includes('Hidden children'), 'Disabling the last directory reader must ignore its late response')
    await settle(() => root.render(<Directory />))
    check(directoryRequests.length === 7, 'Reopening a directory must refresh its current parent')
    await settle(() => directoryRequests[6]!.response.resolve(children('Restored children')))
    await settle()
    await settle(() => root.render(<Directory request={{ ...directoryInput, taskVersion: 2 }} />))
    check(directoryRequests.length === 8 && !container.textContent!.includes('Restored children'), 'A replacement parent task version must not inherit child rows')
    await settle(() => directoryRequests[7]!.response.resolve(children('Version two children')))
    await settle()
    await settle(() => root.render(null))
    check(localQueries.getQueryCache().getAll().length === 0, 'The last directory observer must release its query')
    clearWorkbench()
    passed.push('directory deduplication, parent revision coalescing, authority/version isolation, retry and observer cleanup')

    let draftRetries = 0
    await settle(() =>
      root.render(
        <DraftFeedback
          imageNotice="Image notice"
          draft={{
            error: 'Draft error',
            issues: ['Draft issue'],
            retry: (): void => {
              draftRetries++
            },
          }}
        />,
      ),
    )
    check(
      container.textContent!.includes('Image notice') && container.textContent!.includes('Draft error') && container.textContent!.includes('Draft issue'),
      'Shared draft feedback must retain all observable messages',
    )
    await settle(() => (container.querySelector('button') as HTMLButtonElement).click())
    check(draftRetries === 1, 'Shared draft feedback must invoke the real retry callback once')
    passed.push('shared draft notice, error, issues and retry feedback')
    const team = (revision: number, id = input.conversationId): TeamView => ({ id, revision, mutable: true, reason: null, members: [], tasks: [] })
    await settle(() => useWorkbench.setState({ snapshot: parentSnapshot(1) }))
    await settle(() =>
      root.render(
        <>
          <AgentTeam {...input} />
          <AgentTeam {...input} />
        </>,
      ),
    )
    check(teamReads.length === 1, 'Team subscribers must share one authoritative read')
    await settle(() => teamNotices.forEach((notify) => notify()))
    await settle(() => teamReads[0]!.resolve(team(1)))
    check(teamReads.length === 2, 'A team notice during a read must queue a follow-up')
    await settle(() => teamReads[1]!.resolve(team(2)))
    check(container.textContent!.includes('r2'), 'The refreshed team revision must render')
    await settle(() => (container.querySelector('button') as HTMLButtonElement).click())
    await settle(() => teamReads[2]!.resolve(team(1)))
    check(container.textContent!.includes('r2'), 'An older team response cannot replace a newer revision')
    await settle(() => show(false))
    check(teamNotices.size === 0, 'Hidden team panels must release their subscriptions')
    await settle(() => show(true))
    await settle(() => teamReads.at(-1)!.resolve(team(3)))
    await settle(() => root.render(<AgentTeam {...input} generation="generation-b" />))
    check(!container.textContent!.includes('r3'), 'A new team generation must not inherit previous data')
    const retiredTeam = teamReads.at(-1)!
    await settle(() => root.render(null))
    await settle(() => retiredTeam.resolve(team(4)))
    check(localQueries.getQueryCache().getAll().length === 0, 'Late team replies cannot restore removed queries')
    passed.push('team read deduplication, notice follow-up, monotonic revisions, visibility and generation cleanup')

    const web: WebSettings = { revision: 1, config: defaultWebSearchConfig(), hasKey: true, ready: true, reason: null, persistence: 'protected', protectedStorage: true }
    await settle(() =>
      root.render(
        <>
          <WebSettingsPanel {...input} />
          <WebSettingsPanel {...input} />
        </>,
      ),
    )
    check(webReads.length === 1, 'Web settings subscribers must share the initial read')
    await settle(() => webReads[0]!.resolve(web))
    await settle(() => {
      const model = container.querySelector<HTMLInputElement>('#web-model')!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(model, 'draft-model')
      model.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle(() => {
      void localQueries.refetchQueries({ queryKey: ['web-settings', input.scopeId, input.generation] })
    })
    await settle(() => webReads[1]!.resolve({ ...web, revision: 2, config: { ...web.config, model: 'background-model' } }))
    check(container.querySelector<HTMLInputElement>('#web-model')!.value === 'draft-model', 'A background settings refresh must not overwrite a draft')
    await settle(() => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    check(webSaves[0]?.expectedRevision === 1 && webSaves[0]?.config.model === 'draft-model', 'Saving must retain the draft revision and edited values')
    check(container.textContent!.includes('网页检索配置已保存'), 'The acknowledged settings save must render feedback')
    await settle(() => root.render(<WebSettingsPanel {...input} generation="generation-b" />))
    check(container.querySelector<HTMLInputElement>('#web-model')!.value !== 'draft-model', 'A replacement profile generation must reset its setting draft')
    const retiredWeb = webReads.at(-1)!
    await settle(() => root.render(null))
    await settle(() => retiredWeb.resolve(web))
    check(localQueries.getQueryCache().getAll().length === 0, 'Late settings reads cannot restore removed queries')
    passed.push('web settings deduplication, draft preservation, revision-aware saves and generation cleanup')

    const preview = (text: string): ResourceContent => ({ kind: 'file', name: 'note.txt', text, offset: 0, total: text.length, next: null })
    const resource = { kind: 'file' as const, id: 'preview-regression', version: 1 }
    await settle(() => root.render(<FileResource scope={scope} resource={resource} visible />))
    await settle(() => [...container.querySelectorAll('button')].find((button) => button.textContent === '取消预览')!.click())
    check(cancelledFiles.has(fileReads[0]!.id!), 'Cancelling a file preview must release its real request')
    await settle(() => fileReads[0]!.response.resolve(preview('Cancelled preview body')))
    check(!container.textContent!.includes('Cancelled preview body'), 'A cancelled file reply cannot restore preview content')
    await settle(() => [...container.querySelectorAll('button')].find((button) => button.textContent === '重新加载')!.click())
    await settle(() => fileReads[1]!.response.resolve(preview('Authorized preview body')))
    check(container.textContent!.includes('Authorized preview body'), 'The file preview layer must render the authorized response')
    await settle(() => useWorkbench.setState({ snapshot: { ...parentSnapshot(1), projectAccess: { [input.projectId]: 'c'.repeat(64) } } }))
    check(!container.textContent!.includes('Authorized preview body'), 'A changed file grant must immediately hide retained preview content')
    await settle(() => root.render(null))
    await settle(() => fileReads.at(-1)!.response.resolve(preview('Retired preview body')))
    clearWorkbench()
    passed.push('file preview cancellation, reload, authorization invalidation and late-response cleanup')
    return passed
  } finally {
    await settle(() => root.unmount())
    container.remove()
    Reflect.deleteProperty(window, 'harness')
    Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
  }
}

Object.assign(window, { runObservationChecks })
