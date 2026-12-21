/** Conversation dock with jump-to-latest, command feedback, queue and composer controls. */

import type { ReactElement } from 'react'
import { ArrowDown } from 'lucide-react'
import { isCompactCommand } from '@workspace/shared/tasks'
import { Button } from '@workspace/ui/components/button'
import { deliveryLabels } from '../execution/task-presentation.ts'
import type { TaskConversationController } from './task-conversation-state.ts'
import { ConversationComposer } from './conversation-composer.tsx'
import { ConversationQueue } from './conversation-queue.tsx'

const commandFeedbackText = (receipt: NonNullable<TaskConversationController['firstReceipt']>): string => {
  const action = receipt.command.action
  if (action.kind === 'submit_turn' && receipt.result.status === 'applied') return isCompactCommand(action.text) ? '上下文维护请求已接收' : '输入已接收并保存'
  return `${action.kind === 'stop' ? '停止' : '任务请求'}：${deliveryLabels[receipt.result.status]}`
}

/** Active command status message for the composer dock. */
const ConversationSubmissionFeedback = ({
  message,
  busy,
  error,
  acknowledgeInput,
  receipts,
  commandId,
}: Pick<TaskConversationController, 'message' | 'busy' | 'error' | 'acknowledgeInput' | 'receipts' | 'commandId'>): ReactElement | null =>
  message && (busy || error || !acknowledgeInput || !receipts.some((receipt): boolean => receipt.command.command_id === commandId)) ? (
    <p className="command-feedback" role={error ? 'alert' : 'status'}>
      {message}
    </p>
  ) : null

/** Latest command receipt status line. */
const ConversationReceiptFeedback = ({ receipt }: { receipt: NonNullable<TaskConversationController['firstReceipt']> }): ReactElement => (
  <p key={receipt.command.command_id} className="command-feedback" role="status">
    {commandFeedbackText(receipt)}
    {receipt.result.reason ? `（${receipt.result.reason}）` : ''}
  </p>
)

/** Rejected commands with one-click restoration into the current draft. */
const ConversationFailedSubmissions = ({
  failedSubmissions,
  draftReady,
  restore,
}: {
  failedSubmissions: TaskConversationController['failedSubmissions']
  draftReady: boolean
  restore: TaskConversationController['restore']
}): ReactElement => (
  <>
    {failedSubmissions.map((command): ReactElement => (
      <div key={command.command_id} className="command-feedback" role="status">
        提交失败，草稿已保留：{'text' in command.action ? command.action.text : ''}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={!draftReady}
          onClick={(): void => {
            if ('text' in command.action) restore(command.action.text, command.action.kind === 'submit_turn' ? command.action.chatInputId : undefined)
          }}
        >
          恢复失败草稿
        </Button>
      </div>
    ))}
  </>
)

/** Bottom dock retaining composer, queue and command/error feedback. */
export const ConversationDock = ({ controller }: { controller: TaskConversationController }): ReactElement => {
  const {
    reading,
    message,
    busy,
    error,
    acknowledgeInput,
    receipts,
    commandId,
    firstReceipt,
    failedSubmissions,
    submission,
    restore,
    historyInput,
    task,
    row,
    disabled,
    session,
    legacyFakeReadOnly,
    status,
    send,
  } = controller
  return (
    <div className="conversation-dock">
      {!reading.following ? (
        <Button className="jump-to-latest" variant="outline" size="sm" onClick={reading.latest}>
          <ArrowDown data-icon="inline-start" />
          回到最新
        </Button>
      ) : null}
      <div className="conversation-dock-content">
        <ConversationSubmissionFeedback message={message} busy={busy} error={error} acknowledgeInput={acknowledgeInput} receipts={receipts} commandId={commandId} />
        {firstReceipt ? <ConversationReceiptFeedback receipt={firstReceipt} /> : null}
        <ConversationFailedSubmissions failedSubmissions={failedSubmissions} draftReady={submission.draftReady} restore={restore} />
        <ConversationQueue
          scope={historyInput}
          conversation={task.conversation}
          running={task.phase === 'running'}
          canResume={task.task_id === task.conversation?.latestTaskId && ['completed', 'cancelled'].includes(task.phase)}
          receipts={receipts}
          disabled={disabled}
          projectVersion={row.current_project_version}
          send={send}
          restore={(value, id): void => {
            restore(value, id)
          }}
        />
        <ConversationComposer row={row} archived={!!session?.archived} disabled={disabled} readOnly={legacyFakeReadOnly} status={status} submission={submission} />
      </div>
    </div>
  )
}
