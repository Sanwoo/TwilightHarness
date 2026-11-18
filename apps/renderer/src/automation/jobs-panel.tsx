import type { JobDirectory, JobListRequest, JobOutput, JobView } from '@workspace/shared'
import { jobTerminal } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { useState, type ReactElement } from 'react'
import { localQueryKey, useLocalQuery } from '../app/query-client.ts'
import { useResourceAccess } from '../workbench/resources/resource-catalog.ts'
import { useBackgroundActivity } from './background-activity.ts'
import { ReadingVisibility, useReadingVisible } from '../hooks/reading-visibility.ts'
import { useVisiblePolling } from '../hooks/use-visible-polling.ts'

const statuses: Record<JobView['status'], string> = { running: '运行中', stopping: '正在停止', completed: '已完成', killed: '已取消', failed: '失败' }

const JobOutputView = ({ input, job, visible }: { input: JobListRequest; job: JobView; visible: boolean }): ReactElement => {
  const access = useResourceAccess(input.projectId)
  const identity = JSON.stringify([input.scopeId, input.generation, input.projectId, input.conversationId, job.id, access])
  const [position, setPosition] = useState({ identity, from: 0 })
  if (position.identity !== identity) setPosition({ identity, from: 0 })
  const from = position.identity === identity ? position.from : 0
  const setFrom = (from: number): void => setPosition({ identity, from })
  const result = useLocalQuery<JobOutput>({
    queryKey: localQueryKey('job-output', input, identity, job.output.total, job.output.earliest, from),
    enabled: visible,
    read: () => window.harness!.getJobOutput({ ...input, jobId: job.id, from, limit: 16384 }),
  })
  const page = result.data
  return (
    <section aria-label={`Job ${job.id} 输出`} className="mt-3 flex min-w-0 flex-col gap-3">
      {result.isError ? (
        <div role="alert">
          输出读取失败，请重试。
          <Button
            size="sm"
            variant="ghost"
            disabled={result.isFetching}
            onClick={(): void => {
              void result.refetch()
            }}
          >
            重试读取输出
          </Button>
        </div>
      ) : page ? (
        <>
          {page.lossy || page.job.output.earliest > 0 ? <p role="status">较早输出已裁剪，从字节 {page.from} 开始。</p> : null}
          <pre className="max-h-64 overflow-auto rounded border p-3 text-xs break-all whitespace-pre-wrap">{page.text || '暂无输出'}</pre>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground text-xs">
              字节 {page.from}–{page.next} / {page.job.output.total}
            </span>
            <Button size="sm" variant="outline" disabled={page.next >= page.job.output.total} onClick={(): void => setFrom(page.next)}>
              下一页输出
            </Button>
            <Button size="sm" variant="ghost" onClick={(): void => setFrom(Math.max(page.job.output.earliest, page.job.output.total - 16384))}>
              最新输出
            </Button>
            <Button size="sm" variant="ghost" disabled={page.from <= page.job.output.earliest} onClick={(): void => setFrom(page.job.output.earliest)}>
              最早保留输出
            </Button>
          </div>
        </>
      ) : (
        <p role="status">正在读取输出…</p>
      )}
    </section>
  )
}

const JobRow = ({ input, job, refresh }: { input: JobListRequest; job: JobView; refresh: () => void }): ReactElement => {
  const visible = useReadingVisible()
  const [open, setOpen] = useState(false)
  const [visited, setVisited] = useState(false)
  if (open && !visited) setVisited(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <details className="my-3 min-w-0 rounded-lg border p-4" onToggle={(event): void => setOpen(event.currentTarget.open)} data-job-id={job.id}>
      <summary className="cursor-pointer break-all">
        {statuses[job.status]} · {job.kind} · {job.label.slice(0, 120)}
        {job.label.length > 120 ? '…' : ''}
      </summary>
      <p className="text-muted-foreground my-2 text-xs break-all">
        {job.id} · 来源 {job.source.childId ? `子 Agent ${job.source.childId.slice(0, 8)}` : '主会话'} · {job.source.taskId.slice(0, 8)} v{job.source.taskVersion} · {job.delivery}
      </p>
      {job.progress ? (
        <p role="status" className="text-sm break-all">
          {job.progress}
        </p>
      ) : null}
      {job.detail ? <p className="text-sm break-all">{job.detail}</p> : null}
      {job.resourcesMayRemain ? <p role="alert">清理未确认，系统资源可能仍有残留。</p> : null}
      {!jobTerminal(job.status) ? (
        <Button
          className="mt-3"
          size="sm"
          variant="outline"
          disabled={busy || job.status === 'stopping'}
          onClick={(): void => {
            setBusy(true)
            void window
              .harness!.cancelJob({ ...input, jobId: job.id })
              .then(
                (): void => {
                  setError('')
                  refresh()
                },
                (): void => setError('取消请求失败，请刷新核验。'),
              )
              .finally(() => setBusy(false))
          }}
        >
          {job.status === 'stopping' ? '等待进程清理' : '取消 Job'}
        </Button>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {visited ? <JobOutputView input={input} job={job} visible={open && visible} /> : null}
    </details>
  )
}

/** A user-only paged read never consumes the model cursor. History has no executable controls. */
export const JobsPanel = ({ input }: { input: JobListRequest }): ReactElement | null => {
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
    () => window.harness!.getJobs({ scopeId, generation, projectId, conversationId }),
    (value) => {
      setDirectory(value)
      setError('')
    },
    () => {
      setDirectory(null)
      setError('无法读取后台 Job。')
    },
    open && visible && !activity.loading,
  )
  const activeCount = activity.summary?.jobs.active ?? 0
  if (!activity.loading && !activity.error && !error && !activity.summary?.jobs.count) return null
  return (
    <details data-jobs-panel className="my-3 min-w-0 shrink-0 rounded-lg border p-4" onToggle={(event): void => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm">
        后台 Jobs{activity.summary?.jobs.count ? ` · ${activity.summary.jobs.count}` : ''}
        {activeCount ? ` · ${activeCount} 个活动任务` : ''}
      </summary>
      {visited ? (
        <ReadingVisibility value={open && visible}>
          <section aria-label="后台 Jobs" className="max-h-[40vh] overflow-y-auto">
            <Button className="mt-3" variant="ghost" size="sm" disabled={activity.loading} onClick={activity.refresh}>
              刷新 Jobs
            </Button>
            {error || activity.error ? (
              <p role="alert">{error || activity.error}</p>
            ) : directory ? (
              <>
                <h3 className="mt-3 text-sm font-medium">当前 Host</h3>
                {directory.live.length ? (
                  directory.live.map((job) => <JobRow key={job.id} input={input} job={job} refresh={activity.refresh} />)
                ) : (
                  <p className="text-muted-foreground text-sm">暂无 Job</p>
                )}
                {directory.history.length ? (
                  <>
                    <h3 className="mt-3 text-sm font-medium">历史记录 · 不恢复进程</h3>
                    {directory.history.map(({ job, event }) => (
                      <p key={job.id} className="my-2 text-xs break-all">
                        {event === 'job/registered' ? '结束状态未记录' : statuses[job.status]} · {job.kind} · {job.label.slice(0, 120)}
                        {job.label.length > 120 ? '…' : ''} · {job.id}
                        {job.resourcesMayRemain ? ' · 清理未确认' : ''} · 输出已释放或不属于当前 Host
                      </p>
                    ))}
                  </>
                ) : null}
              </>
            ) : (
              <p role="status">正在读取 Job…</p>
            )}
          </section>
        </ReadingVisibility>
      ) : null}
    </details>
  )
}
