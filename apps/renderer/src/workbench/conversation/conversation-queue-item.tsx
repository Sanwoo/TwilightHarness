/**
 * Module: renderer/workbench/conversation/conversation-queue-item
 * Responsibility: present one durable queue turn with status, provenance and eligible actions.
 * Boundary: actions stay behind parent-provided callbacks and revision checks.
 */
import type { ReactElement } from 'react'
import type { ConversationView } from '@workspace/shared/sessions'
import { Button } from '@workspace/ui/components/button'
import { Badge } from '@workspace/ui/components/badge'

type QueueTurn = ConversationView['turns'][number]

const labels = { waiting: '等待', claimed: '已领取', processing: '处理中', completed: '已完成', consumed: '已提交模型', failed: '失败 · 草稿已保留', withdrawn: '已撤回' }

const queueTurnLabel = (turn: QueueTurn): string => {
  if (turn.status !== 'waiting') return turn.included.length && turn.consumedAt === undefined ? '请求已构建 · 提交未确认' : labels[turn.status]
  if (turn.target !== 'next-step') return '等待下一轮'
  return turn.wakeup ? '等待下一步' : '等待下一步 · 不唤醒'
}

interface QueueItemActionsProps {
  turn: QueueTurn
  pending: boolean
  disabled: boolean
  running: boolean
  held: boolean
  onEdit: (turn: QueueTurn) => void
  onSteer: (turn: QueueTurn) => void
  onWithdraw: (turn: QueueTurn) => void
  onRestore: (turn: QueueTurn) => void
}

const QueueItemActions = ({ turn, pending, disabled, running, held, onEdit, onSteer, onWithdraw, onRestore }: QueueItemActionsProps): ReactElement => (
  <div className="flex flex-wrap gap-2">
    {turn.status === 'waiting' && turn.source.kind === 'user' ? (
      <>
        <Button type="button" size="sm" variant="ghost" disabled={disabled || pending} onClick={(): void => onEdit(turn)}>
          编辑要求
        </Button>
        {running && !held && turn.target === 'next-turn' ? (
          <Button type="button" size="sm" variant="ghost" disabled={disabled || pending} onClick={(): void => onSteer(turn)}>
            转为引导
          </Button>
        ) : null}
        <Button type="button" size="sm" variant="ghost" disabled={disabled || pending} onClick={(): void => onWithdraw(turn)}>
          撤回要求
        </Button>
      </>
    ) : (turn.status === 'failed' || (turn.status === 'claimed' && held)) && turn.source.kind === 'user' ? (
      <Button type="button" size="sm" variant="ghost" onClick={(): void => onRestore(turn)}>
        恢复到输入框
      </Button>
    ) : null}
  </div>
)

const sourceDetail = (source: QueueTurn['source']): string => {
  if (source.kind === 'user-question-reply') return source.callId
  if (source.kind === 'goal') return `第 ${source.round} 轮 · v${source.revision} · ${source.id}`
  return 'id' in source ? source.id : ''
}

/** Render one durable queue row; only an unclaimed item exposes edit/withdraw through parent callbacks. */
export const ConversationQueueItem = ({ turn, pending, disabled, running, held, onEdit, onSteer, onWithdraw, onRestore }: QueueItemActionsProps): ReactElement => (
  <li className="flex min-w-0 flex-col gap-2 border-t pt-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <span className="queue-item-text" title={turn.text}>
        {turn.text}
      </span>
      <Badge variant="secondary">{queueTurnLabel(turn)}</Badge>
    </div>
    {turn.source.kind !== 'user' ? (
      <p className="text-muted-foreground">
        {turn.source.kind === 'user-question-reply' ? '问答回复' : '后台来源'}：{turn.source.kind} · {sourceDetail(turn.source)}
      </p>
    ) : null}
    {turn.notice ? <p className="text-muted-foreground">{turn.notice}</p> : null}
    {pending ? <p role="status">修改已提交，等待执行电脑确认。</p> : null}
    <QueueItemActions turn={turn} pending={pending} disabled={disabled} running={running} held={held} onEdit={onEdit} onSteer={onSteer} onWithdraw={onWithdraw} onRestore={onRestore} />
  </li>
)
