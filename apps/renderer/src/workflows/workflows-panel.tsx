import { useVisiblePolling } from '../hooks/use-visible-polling.ts'
import { useBackgroundActivity, usePageVisible } from '../hooks/background-activity.ts'
import { useState, type ReactElement } from 'react'
import type { JobListRequest, WorkflowDirectory, WorkflowEvent } from '@workspace/contracts'
import { Button } from '@workspace/ui/components/button'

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
  const activity = useBackgroundActivity(input)
  const visible = usePageVisible()
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<WorkflowDirectory>([])
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const { scopeId, generation, projectId, conversationId } = input
  useVisiblePolling(
    JSON.stringify([scopeId, generation, projectId, conversationId, revision, activity.revision]),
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
    open,
  )
  if (!activity.summary?.workflows.count && !activity.error && !error) return null
  return (
    <details className="my-3 shrink-0 rounded border px-3 py-2" onToggle={(event): void => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm">Workflows · {activity.summary?.workflows.count ?? rows.length}</summary>
      {open && visible ? (
        <section aria-label="Workflow 记录" className="max-h-[40vh] overflow-y-auto">
          <Button variant="ghost" size="sm" onClick={(): void => setRevision((value) => value + 1)}>
            刷新 Workflow
          </Button>
          {error || activity.error ? (
            <p role="alert">{error || activity.error}</p>
          ) : (
            rows.map(({ record, events }) => {
              const lastPhase = events.filter((event) => event.type === 'workflow/phase').at(-1)
              const ended = record.event.type === 'workflow/end'
              return (
                <details key={record.runId} data-workflow-id={record.runId} className="my-2 rounded border p-3">
                  <summary className="cursor-pointer text-sm break-all">
                    {record.meta.name} · {record.jobId ? '后台 Job' : ended ? '脚本已结束' : '结束状态未记录'}
                    {lastPhase ? ` · ${lastPhase.title}` : ''}
                  </summary>
                  <p className="text-muted-foreground my-2 text-xs break-all">
                    Run {record.runId}
                    {record.jobId ? ` · Job ${record.jobId}（状态与取消见后台 Jobs）` : ''}
                  </p>
                  {!ended ? <p className="text-muted-foreground text-xs">仅展示记录；重启不恢复脚本。</p> : null}
                  <ol aria-label={`${record.meta.name} 阶段与成员`} className="space-y-1 text-xs break-all whitespace-pre-wrap">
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
