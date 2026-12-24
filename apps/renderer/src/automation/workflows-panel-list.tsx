/** Workflow run records and stage/member event presentation. */
import type { WorkflowDirectory, WorkflowEvent } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Disclosure } from '@workspace/ui/composites/disclosure'
import type { ReactElement } from 'react'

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

const WorkflowRunCard = ({ record, events }: WorkflowDirectory[number]): ReactElement => {
  const lastPhase = events.findLast((event) => event.type === 'workflow/phase')
  const ended = record.event.type === 'workflow/end'
  return (
    <Disclosure
      data-workflow-id={record.runId}
      className="my-3 min-w-0 rounded-lg border p-4"
      triggerClassName="cursor-pointer text-sm break-all"
      summary={
        <>
          {record.meta.name} · {record.jobId ? '后台 Job' : ended ? '脚本已结束' : '结束状态未记录'}
          {lastPhase ? ` · ${lastPhase.title}` : ''}
        </>
      }
    >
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
            const panel = document.querySelector<HTMLElement>('[data-jobs-panel]')
            const trigger = panel?.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')
            if (panel && trigger) {
              if (trigger.getAttribute('data-state') === 'closed') trigger.click()
              panel.scrollIntoView({ block: 'nearest' })
            }
          }}
        >
          查看所属 Job
        </Button>
      ) : null}
    </Disclosure>
  )
}

/** Render workflow history rows with refresh and error states under the panel section landmark. */
export const WorkflowList = ({ rows, error, loading, onRefresh }: { rows: WorkflowDirectory; error: string; loading: boolean; onRefresh: () => void }): ReactElement => (
  <section aria-label="Workflow 记录" className="max-h-[40vh] overflow-y-auto">
    <Button className="mt-3" variant="ghost" size="sm" disabled={loading} onClick={onRefresh}>
      刷新 Workflow
    </Button>
    {error ? <p role="alert">{error}</p> : rows.map(({ record, events }) => <WorkflowRunCard key={record.runId} record={record} events={events} />)}
  </section>
)
