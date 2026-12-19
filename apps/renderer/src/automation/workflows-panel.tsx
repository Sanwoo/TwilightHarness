import type { JobListRequest, WorkflowDirectory } from '@workspace/shared/capabilities'
import { useState, type ReactElement } from 'react'
import { useBackgroundActivity } from './background-activity.ts'
import { useReadingVisible } from '../hooks/reading-visibility.ts'
import { useVisiblePolling } from '../hooks/use-visible-polling.ts'
import { desktopClient } from '../app/clients/automation.ts'
import { WorkflowList } from './workflows-panel-list.tsx'

/** History is observational. Background lifecycle and cancellation remain owned by the Jobs panel. */
export const WorkflowsPanel = ({ input }: { input: JobListRequest }): ReactElement | null => {
  const visible = useReadingVisible()
  const activity = useBackgroundActivity(input, visible)
  const [open, setOpen] = useState(false)
  const [visited, setVisited] = useState(false)
  if (open && !visited) setVisited(true)
  const [rows, setRows] = useState<WorkflowDirectory>([])
  const [error, setError] = useState('')
  const { scopeId, generation, projectId, conversationId } = input
  useVisiblePolling(
    JSON.stringify([scopeId, generation, projectId, conversationId, activity.revision]),
    activity.summary?.workflows.active ? 800 : null,
    () => desktopClient.getWorkflows({ scopeId, generation, projectId, conversationId }),
    (value) => {
      setRows(value)
      setError('')
    },
    () => {
      setRows([])
      setError('无法读取 Workflow 记录。')
    },
    open && visible && !activity.loading,
  )
  if (!activity.summary?.workflows.count && !activity.error && !error) return null
  return (
    <details data-workflows-panel className="my-3 min-w-0 shrink-0 rounded-lg border p-4" onToggle={(event): void => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm">Workflows · {activity.summary?.workflows.count ?? rows.length}</summary>
      {visited ? <WorkflowList rows={rows} error={error || activity.error} loading={activity.loading} onRefresh={activity.refresh} /> : null}
    </details>
  )
}
