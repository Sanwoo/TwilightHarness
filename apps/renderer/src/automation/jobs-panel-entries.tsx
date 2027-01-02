/** Presentational job directory rows, output paging and history entries. */
import { type JobDirectory, type JobListRequest, type JobOutput, type JobView, jobTerminal } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { Disclosure } from '@workspace/ui/composites/disclosure'
import { useState, type ReactElement } from 'react'
import { toast } from 'sonner'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { localQueryKey, useLocalQuery } from '../app/query-client.ts'
import { useResourceAccess } from '../workbench/resources/resource-catalog.ts'
import { useReadingVisible } from '../hooks/reading-visibility.ts'
import { desktopClient } from '../app/clients/automation.ts'
import { PlainCodeBlock } from '../workbench/markdown/code-block-view.tsx'

const jobTitle = (job: JobView): string => `${job.label.slice(0, 120)}${job.label.length > 120 ? '…' : ''}`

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
    read: () => desktopClient.getJobOutput({ ...input, jobId: job.id, from, limit: 16384 }),
  })
  const page = result.data
  return (
    <section aria-label={`Job ${job.id} 输出`} className="mt-3 flex min-w-0 flex-col gap-3">
      {result.isError ? (
        <div role="alert">
          Job 输出读取失败：{ipcErrorMessage(result.error, '请重试或刷新 Job 列表。')}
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
          <PlainCodeBlock ansi text={page.text || '暂无输出'} className="max-h-64 overflow-y-auto text-xs" />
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
        <div role="status" aria-label="正在读取输出…" aria-busy="true" className="flex flex-col gap-2">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-32 w-full rounded border" />
          <div className="flex flex-wrap gap-2" aria-hidden="true">
            <Skeleton className="h-8 w-20 rounded-md" />
            <Skeleton className="h-8 w-16 rounded-md" />
            <Skeleton className="h-8 w-16 rounded-md" />
          </div>
        </div>
      )}
    </section>
  )
}

const JobRow = ({ input, job, refresh, readOnly }: { input: JobListRequest; job: JobView; refresh: () => void; readOnly?: boolean }): ReactElement => {
  const visible = useReadingVisible()
  const [open, setOpen] = useState(false)
  const [visited, setVisited] = useState(false)
  if (open && !visited) setVisited(true)
  const [busy, setBusy] = useState(false)
  return (
    <Disclosure
      className="my-3 min-w-0 rounded-lg border p-4"
      triggerClassName="cursor-pointer break-all"
      onOpenChange={setOpen}
      data-job-id={job.id}
      summary={
        <>
          {statuses[job.status]} · {job.kind} · {jobTitle(job)}
        </>
      }
    >
      <p className="text-muted-foreground my-2 text-xs break-all">
        {job.id} · 来源 {job.source.childId ? `子 Agent ${job.source.childId.slice(0, 8)}` : '主会话'} · {job.source.taskId.slice(0, 8)} v{job.source.taskVersion} · {job.delivery}
      </p>
      {job.progress ? (
        <p role="status" className="text-sm break-all">
          {job.progress}
        </p>
      ) : null}
      {job.detail ? <p className="text-sm break-all">{job.detail}</p> : null}
      {job.resourcesMayRemain ? <p role="alert">后台进程清理未确认，系统资源可能仍有残留。</p> : null}
      {!readOnly && !jobTerminal(job.status) ? (
        <Button
          className="mt-3"
          size="sm"
          variant="outline"
          disabled={busy || job.status === 'stopping'}
          onClick={(): void => {
            setBusy(true)
            void desktopClient
              .cancelJob({ ...input, jobId: job.id })
              .then(
                (): void => {
                  refresh()
                },
                (error: unknown): void => {
                  toast.error(ipcErrorMessage(error, '取消后台 Job 失败，请刷新后重试。'), { id: `job-cancel:${job.id}` })
                },
              )
              .finally(() => setBusy(false))
          }}
        >
          {job.status === 'stopping' ? '等待进程清理' : '取消 Job'}
        </Button>
      ) : null}
      {visited ? <JobOutputView input={input} job={job} visible={open && visible} /> : null}
    </Disclosure>
  )
}

/** Live and historical job rows for the current host directory. */
export const JobDirectorySection = ({
  input,
  directory,
  error,
  loading,
  refresh,
  readOnly: readOnlyInput,
}: {
  input: JobListRequest
  directory: JobDirectory | null
  error: string
  loading: boolean
  refresh: () => void
  readOnly?: boolean
}): ReactElement => {
  const readOnly = readOnlyInput === undefined ? false : readOnlyInput
  return (
    <>
      <Button className="mt-3" variant="ghost" size="sm" disabled={loading} onClick={refresh}>
        刷新 Jobs
      </Button>
      {error ? (
        <p role="alert">{error}</p>
      ) : directory ? (
        <>
          <h3 className="mt-3 text-sm font-medium">当前 Host</h3>
          {directory.live.length ? (
            directory.live.map((job) => <JobRow key={job.id} input={input} job={job} refresh={refresh} readOnly={readOnly} />)
          ) : (
            <p className="text-muted-foreground text-sm">暂无 Job</p>
          )}
          {directory.history.length ? (
            <>
              <h3 className="mt-3 text-sm font-medium">历史记录 · 不恢复进程</h3>
              {directory.history.map(({ job, event }) => (
                <p key={job.id} className="my-2 text-xs break-all">
                  {event === 'job/registered' ? '结束状态未记录' : statuses[job.status]} · {job.kind} · {jobTitle(job)} · {job.id}
                  {job.resourcesMayRemain ? ' · 进程清理未确认' : ''} · 输出已释放或不属于当前 Host
                </p>
              ))}
            </>
          ) : null}
        </>
      ) : (
        <div role="status" aria-label="正在读取 Job…" aria-busy="true" className="flex flex-col gap-2">
          <Skeleton className="mt-3 h-4 w-20" />
          <Skeleton className="my-1 h-14 w-full rounded-lg border" />
          <Skeleton className="my-1 h-14 w-full rounded-lg border" />
        </div>
      )}
    </>
  )
}
