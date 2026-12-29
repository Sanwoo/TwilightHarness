import type { ScheduleTask } from '@workspace/shared/schedules'
import type { SessionEntry } from '@workspace/shared/sessions'
import { Button } from '@workspace/ui/components/button'
import { Disclosure } from '@workspace/ui/composites/disclosure'
import type { ReactElement } from 'react'
import { runSources, runStatuses, timeText } from './schedule-utils.ts'

const runSessionId = (run: ScheduleTask['runs'][number]): string | undefined => run.sessionId ?? run.taskId

/** Bounded recent run summary, startup state and openable result-session links shared by schedules and event triggers. */
export const ScheduleRuns = ({
  task,
  executionKind,
  sessionsById,
  onOpenSession,
}: {
  task: Pick<ScheduleTask, 'runs' | 'pendingLaunch'>
  executionKind?: 'command' | 'script' | undefined
  sessionsById: ReadonlyMap<string, SessionEntry>
  onOpenSession: (sessionId: string) => void
}): ReactElement | null => {
  const latest = task.runs[0]
  const openable = (run: ScheduleTask['runs'][number]): { session?: SessionEntry; sessionId?: string } => {
    const sessionId = runSessionId(run)
    if (!sessionId) return {}
    const session = sessionsById.get(sessionId)
    return session ? { sessionId, session } : { sessionId }
  }
  if (!task.pendingLaunch && !latest) return null
  return (
    <div className="grid gap-1 text-xs">
      {task.pendingLaunch ? (
        <p role="status">
          {executionKind ? (executionKind === 'script' ? '正在启动脚本执行…' : '正在启动命令执行…') : '正在启动结果会话…'} · 计划时间{' '}
          <time dateTime={task.pendingLaunch.occurrenceAt}>{timeText(task.pendingLaunch.occurrenceAt)}</time>
        </p>
      ) : null}
      {latest ? (
        <>
          <p>
            {runSources[latest.source]} · {runStatuses[latest.status] ?? latest.status} · 计划时间 {timeText(latest.occurrenceAt)} · 开始 {timeText(latest.startedAt)}
            {latest.reason ? ` · ${latest.reason}` : ''}
          </p>
          {latest.detail ? <p className="text-muted-foreground break-words whitespace-pre-wrap">{latest.detail}</p> : null}
          {executionKind ? (
            <p className="text-muted-foreground">{executionKind === 'script' ? '脚本输出见运行历史' : '命令输出见运行历史'}</p>
          ) : latest.taskId || latest.sessionId ? (
            (() => {
              const { session, sessionId } = openable(latest)
              return session && sessionId ? (
                <Button size="sm" variant="link" className="h-auto px-0 py-1" onClick={() => onOpenSession(sessionId)}>
                  打开结果会话 · {session.title}
                </Button>
              ) : (
                <Button size="sm" variant="link" className="h-auto px-0 py-1" disabled>
                  结果会话不可用
                </Button>
              )
            })()
          ) : null}
        </>
      ) : null}
      {task.runs.length > 1 ? (
        <Disclosure triggerClassName="cursor-pointer" summary={`更早运行记录 · ${task.runs.length - 1}`}>
          <div className="mt-2 grid gap-2">
            {task.runs.slice(1).map((run) => {
              const { session, sessionId } = openable(run)
              return (
                <div key={run.runId} className="border-t pt-2">
                  <p>
                    {runSources[run.source]} · {runStatuses[run.status] ?? run.status} · 计划时间 {timeText(run.occurrenceAt)} · 开始 {timeText(run.startedAt)}
                    {run.reason ? ` · ${run.reason}` : ''}
                  </p>
                  {run.detail ? <p className="text-muted-foreground break-words whitespace-pre-wrap">{run.detail}</p> : null}
                  {executionKind ? (
                    <p className="text-muted-foreground">{executionKind === 'script' ? '脚本输出见运行历史' : '命令输出见运行历史'}</p>
                  ) : run.taskId || run.sessionId ? (
                    session && sessionId ? (
                      <Button size="sm" variant="link" className="h-auto px-0 py-1" onClick={() => onOpenSession(sessionId)}>
                        打开结果会话 · {session.title}
                      </Button>
                    ) : (
                      <Button size="sm" variant="link" className="h-auto px-0 py-1" disabled>
                        结果会话不可用
                      </Button>
                    )
                  ) : null}
                </div>
              )
            })}
          </div>
        </Disclosure>
      ) : null}
    </div>
  )
}
