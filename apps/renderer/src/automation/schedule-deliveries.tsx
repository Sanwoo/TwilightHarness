import type { ScheduleTask } from '@workspace/shared/schedules'
import { Disclosure } from '@workspace/ui/composites/disclosure'
import { useState, type ReactElement } from 'react'
import { statuses, timeText } from './schedule-utils.ts'

/** Mount delivery history only after it is requested, retaining it across directory refreshes. */
export const ScheduleDeliveries = ({ task, turns }: { task: ScheduleTask; turns: ReadonlyMap<string, { status: string }> }): ReactElement => {
  const [visited, setVisited] = useState(false)
  return (
    <Disclosure
      triggerClassName="cursor-pointer"
      summary={`投递记录 · ${task.deliveries.length}`}
      onOpenChange={(open): void => {
        if (open) setVisited(true)
      }}
    >
      {visited ? (
        <>
          {task.earlierRecordsPruned ? <p className="text-muted-foreground mt-2">较早记录已裁剪（保留最近 30 天、最多 200 条）。</p> : null}
          {!task.deliveries.length ? (
            <p className="text-muted-foreground mt-2">暂无已确认回执；不能据此判断是否已入队。</p>
          ) : (
            [...task.deliveries].reverse().map((delivery) => {
              const turn = turns.get(delivery.messageId)
              return (
                <div key={delivery.messageId} className="mt-2 border-t pt-2">
                  <p>投递已确认：{timeText(delivery.deliveredAt)}</p>
                  <p>对应计划时间：{timeText(delivery.scheduledAt)}</p>
                  <p>执行状态：{turn ? (statuses[turn.status] ?? turn.status) : '打开会话核验'}</p>
                  <p className="text-muted-foreground break-words">{delivery.prompt}</p>
                </div>
              )
            })
          )}
        </>
      ) : null}
    </Disclosure>
  )
}
