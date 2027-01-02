import { type JobDirectory, type JobListRequest } from '@workspace/shared/capabilities'
import { useState, type ReactElement } from 'react'
import { useBackgroundActivity } from './background-activity.ts'
import { ReadingVisibility, useReadingVisible } from '../hooks/reading-visibility.ts'
import { useVisiblePolling } from '../hooks/use-visible-polling.ts'
import { desktopClient } from '../app/clients/automation.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { Disclosure } from '@workspace/ui/composites/disclosure'
import { JobDirectorySection } from './jobs-panel-entries.tsx'

const jobsLabel = (count: number, activeCount: number): string => `后台 Jobs${count ? ` · ${count}` : ''}${activeCount ? ` · ${activeCount} 个活动任务` : ''}`

/** A user-only paged read never consumes the model cursor. History has no executable controls. */
export const JobsPanel = ({ input, readOnly: readOnlyInput }: { input: JobListRequest; readOnly?: boolean }): ReactElement | null => {
  const readOnly = readOnlyInput === undefined ? false : readOnlyInput
  const visible = useReadingVisible()
  const activity = useBackgroundActivity(input, visible)
  const [directory, setDirectory] = useState<JobDirectory | null>(null)
  const [open, setOpen] = useState(false)
  const [visited, setVisited] = useState(false)
  if (open && !visited) setVisited(true)
  const [error, setError] = useState('')
  const { scopeId, generation, projectId, conversationId } = input
  useVisiblePolling(
    JSON.stringify([scopeId, generation, projectId, conversationId, activity.revision]),
    activity.summary?.jobs.active ? 800 : null,
    () => desktopClient.getJobs({ scopeId, generation, projectId, conversationId }),
    (value) => {
      setDirectory(value)
      setError('')
    },
    (failure: unknown) => {
      setDirectory(null)
      setError(ipcErrorMessage(failure, '后台 Job 列表读取失败，请重试。'))
    },
    open && visible && !activity.loading,
  )
  const count = activity.summary?.jobs.count ?? 0
  const activeCount = activity.summary?.jobs.active ?? 0
  if (!activity.loading && !activity.error && !error && !count) return null
  return (
    <Disclosure data-jobs-panel className="my-3 min-w-0 shrink-0 rounded-lg border p-4" triggerClassName="cursor-pointer text-sm" summary={jobsLabel(count, activeCount)} onOpenChange={setOpen}>
      {visited ? (
        <ReadingVisibility value={open && visible}>
          <section aria-label="后台 Jobs" className="max-h-[40vh] overflow-y-auto">
            <JobDirectorySection input={input} directory={directory} error={error || activity.error} loading={activity.loading} refresh={activity.refresh} readOnly={readOnly} />
          </section>
        </ReadingVisibility>
      ) : null}
    </Disclosure>
  )
}
