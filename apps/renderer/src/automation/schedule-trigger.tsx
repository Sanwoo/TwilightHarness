/** Local trigger command example for one schedule, honoring the loopback interface state. */
import { AUTOMATION_API_INPUT_MAX_LENGTH, type AutomationApiView } from '@workspace/shared/shell'
import type { ScheduleTask } from '@workspace/shared/schedules'
import { Button } from '@workspace/ui/components/button'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { Disclosure } from '@workspace/ui/composites/disclosure'
import { PlainCodeBlock } from '../workbench/markdown/code-block-view.tsx'
import { useState, type ReactElement } from 'react'

const scheduleTriggerCommand = ({ endpoint, projectId, scheduleId, acceptsInput }: { endpoint: string; projectId: string; scheduleId: string; acceptsInput: boolean }): string =>
  [
    `curl -X POST '${endpoint}/v1/projects/${projectId}/schedules/${scheduleId}/run' \\`,
    ...(acceptsInput
      ? [`  -H 'Authorization: Bearer $TWILIGHT_TOKEN' \\`, `  -H 'Content-Type: application/json' \\`, `  --data '{"input":"在此填写事件上下文（可选）"}'`]
      : [`  -H 'Authorization: Bearer $TWILIGHT_TOKEN'`]),
  ].join('\n')

/** Collapsible copyable trigger example; unavailable states collapse to a short status hint. */
export const ScheduleTriggerSection = ({ task, view, loaded, loadError }: { task: ScheduleTask; view: AutomationApiView | null; loaded: boolean; loadError: boolean }): ReactElement => {
  const [copyMessage, setCopyMessage] = useState('')
  const [copyError, setCopyError] = useState('')
  const acceptsInput = task.target.kind === 'session' || task.target.kind === 'new-session'
  const endpoint = view?.enabled && view.running && view.boundPort !== null ? `http://127.0.0.1:${view.boundPort}` : null
  const active = task.status === 'active' && !task.pendingLaunch
  const loading = !loaded
  const unavailable = loading
    ? undefined
    : loadError || !view
      ? { label: '状态不可用', detail: '本机触发接口状态不可用。' }
      : !view.enabled
        ? { label: '已停用', detail: '本机触发接口已停用，可在“执行与运行 → 本机触发接口”启用。' }
        : !view.running || !endpoint
          ? { label: '未运行', detail: '本机触发接口未运行，请检查令牌或端口。' }
          : !active
            ? task.status !== 'active'
              ? { label: '日程已停用', detail: '日程已停用，不能通过本机触发接口运行。' }
              : { label: '日程正在启动', detail: '日程正在启动，暂不能触发。' }
            : undefined
  const command = endpoint && !unavailable ? scheduleTriggerCommand({ endpoint, projectId: task.projectId, scheduleId: task.record.id, acceptsInput }) : null
  const copy = async (): Promise<void> => {
    if (!command) return
    setCopyMessage('')
    setCopyError('')
    try {
      await navigator.clipboard.writeText(command)
      setCopyMessage('已复制触发命令。')
    } catch {
      setCopyError('复制失败，请手动选择命令并复制。')
    }
  }
  return (
    <div className="grid gap-1 text-xs">
      <Disclosure summary={`外部触发${unavailable ? ` · ${unavailable.label}` : ''}`}>
        <div className="mt-2 grid gap-2">
          {command ? (
            <>
              <p className="text-muted-foreground">
                {acceptsInput
                  ? `仅 127.0.0.1 · 需 Bearer token；$TWILIGHT_TOKEN 请替换为设置页保存的令牌；input 可选（≤${AUTOMATION_API_INPUT_MAX_LENGTH} 字符，作为不可信输入）。`
                  : '仅 127.0.0.1 · 需 Bearer token；$TWILIGHT_TOKEN 请替换为设置页保存的令牌；固定命令/脚本仅支持空请求体触发。'}
              </p>
              <PlainCodeBlock text={command} className="text-xs" />
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" aria-label={`复制触发命令 ${task.record.title}`} onClick={() => void copy()}>
                  复制触发命令
                </Button>
              </div>
              {copyMessage ? <p role="status">{copyMessage}</p> : null}
              {copyError ? (
                <p role="alert" className="text-destructive">
                  {copyError}
                </p>
              ) : null}
            </>
          ) : loading ? (
            <div role="status" aria-label="正在读取本机触发接口状态…" aria-busy="true" className="flex flex-col gap-2">
              <div className="flex flex-col gap-1" aria-hidden="true">
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-2/3" />
              </div>
              <Skeleton className="h-16 w-full rounded-md" aria-hidden="true" />
              <Skeleton className="h-8 w-24 rounded-md" aria-hidden="true" />
            </div>
          ) : (
            <>
              <p role="status" className="text-muted-foreground">
                {unavailable?.detail}
              </p>
              <Button size="sm" variant="outline" disabled>
                复制触发命令
              </Button>
            </>
          )}
        </div>
      </Disclosure>
    </div>
  )
}
