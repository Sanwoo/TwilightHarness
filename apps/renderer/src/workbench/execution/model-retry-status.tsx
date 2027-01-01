import type { ReactElement } from 'react'
import type { TurnExecution } from '@workspace/shared/tasks'
import { Button } from '@workspace/ui/components/button'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Trace, TraceDescription, TraceIcon, TraceLine, TraceTitle } from '@workspace/ui/components/trace'

/** Display committed retry state; the ordinary Turn Stop action owns cancellation. */
export const ModelRetryStatus = ({ execution, stop, disabled }: { execution: TurnExecution | undefined; stop?: (() => void) | undefined; disabled: boolean }): ReactElement | null => {
  const retry = execution?.retries?.at(-1)
  if (!retry || retry.status === 'settled' || execution?.outcome || execution?.status !== 'running') return null
  return (
    <Alert role="status" aria-label="模型请求重试状态">
      <AlertDescription>
        <Trace>
          <TraceLine status="running">
            <TraceIcon status="running" />
            <div className="min-w-0 flex-1">
              <TraceTitle>
                {retry.provider} · {retry.status === 'waiting' ? `等待 ${(retry.delayMs / 1000).toFixed(1)} 秒后重试` : '正在重试'} · 第 {retry.retry}
                {retry.maxRetries === undefined ? ' 次（不限次数）' : ` / ${retry.maxRetries} 次`} · {retry.failure.code}
              </TraceTitle>
              <TraceDescription>已发送 {execution.requestCount ?? 0} 次模型请求</TraceDescription>
            </div>
            {stop ? (
              <Button variant="outline" size="sm" disabled={disabled} onClick={stop}>
                停止重试
              </Button>
            ) : null}
          </TraceLine>
        </Trace>
      </AlertDescription>
    </Alert>
  )
}
