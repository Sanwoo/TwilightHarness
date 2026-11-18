import type { JobListRequest, WorkflowDirectory, WorkflowEvent } from '@workspace/shared'
import { Button } from '@workspace/ui/components/button'
import { useState, type ReactElement } from 'react'
import { useBackgroundActivity } from './background-activity.ts'
import { useReadingVisible } from '../hooks/reading-visibility.ts'
import { useVisiblePolling } from '../hooks/use-visible-polling.ts'

const eventText = (event: WorkflowEvent): string => {
  switch (event.type) {
    case 'workflow/start':
      return '开始'
    case 'workflow/phase':
      return `阶段：${event.title}`
    case 'workflow/log':
      return event.message
    case 'workflow/agent-start':
      return `${event.member.phase ? `${event.member.phase} · ` : ''}${event.member.label} · 子 Agent ${event.member.childId}`
    case 'workflow/agent-end':
      return `${event.member.label} · ${event.outcome === 'completed' ? '完成' : event.outcome === 'cancelled' ? '取消' : '失败（null）'}`
    case 'workflow/end':
      return event.result.stopReason === 'completed'
        ? `脚本返回：${JSON.stringify(event.result.value)}`
        : `脚本${event.result.stopReason === 'cancelled' ? '取消' : '失败'}：${event.result.error ?? ''}`
  }
}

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
    () => window.harness!.getWorkflows({ scopeId, generation, projectId, conversationId }),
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
      {visited ? (
        <section aria-label="Workflow 记录" className="max-h-[40vh] overflow-y-auto">
          <Button className="mt-3" variant="ghost" size="sm" disabled={activity.loading} onClick={activity.refresh}>
            刷新 Workflow
          </Button>
          {error || activity.error ? (
            <p role="alert">{error || activity.error}</p>
          ) : (
            rows.map(({ record, events }) => {
              const lastPhase = events.findLast((event) => event.type === 'workflow/phase')
              const ended = record.event.type === 'workflow/end'
              return (
                <details key={record.runId} data-workflow-id={record.runId} className="my-3 min-w-0 rounded-lg border p-4">
                  <summary className="cursor-pointer text-sm break-all">
                    {record.meta.name} · {record.jobId ? '后台 Job' : ended ? '脚本已结束' : '结束状态未记录'}
                    {lastPhase ? ` · ${lastPhase.title}` : ''}
                  </summary>
                  <p className="text-muted-foreground my-2 text-xs break-all">
                    Run {record.runId}
                    {record.jobId ? ` · Job ${record.jobId}（状态与取消见后台 Jobs）` : ''}
                  </p>
                  {!ended ? <p className="text-muted-foreground text-xs">仅展示记录；重启不恢复脚本。</p> : null}
                  <ol aria-label={`${record.meta.name} 阶段与成员`} className="flex flex-col gap-1 text-xs break-all whitespace-pre-wrap">
                    {events.map((event, index) => (
                      <li key={index}>{eventText(event)}</li>
                    ))}
                  </ol>
                  {record.jobId ? (
                    <Button
                      size="sm"
                      variant="link"
                      onClick={(): void => {
                        const panel = document.querySelector<HTMLDetailsElement>('[data-jobs-panel]')
                        if (panel) {
                          panel.open = true
                          panel.scrollIntoView({ block: 'nearest' })
                        }
                      }}
                    >
                      查看所属 Job
                    </Button>
                  ) : null}
                </details>
              )
            })
          )}
        </section>
      ) : null}
    </details>
  )
}
