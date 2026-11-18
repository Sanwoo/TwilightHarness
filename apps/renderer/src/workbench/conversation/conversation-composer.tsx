import type { ChatReference, TaskViewRow } from '@workspace/shared'
import { chatText } from '@workspace/shared/sessions'
import { planModeLabel, taskTerminal } from '@workspace/shared/tasks'
import { Button } from '@workspace/ui/components/button'
import { ArrowUp, Check, LoaderCircle, Monitor, Square } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import { SpeechInput } from './speech/speech-input.tsx'
import { useStructuredDraft } from './editor/structured-drafts.ts'
import { DraftFeedback } from './draft-feedback.tsx'
import { ComposerEditor } from './editor/composer-editor.tsx'

import { newConversation } from '../workspace-shell.ts'
import type { TaskSubmission } from '../execution/use-task-submission.ts'
import { attachmentSubmitState, useChatAttachments } from './editor/chat-attachment-state.ts'
import { ChatAttachmentButton, ChatAttachmentList, ChatFilePreview } from './editor/chat-attachments.tsx'

/** Present one retained draft, its local attachments and the current task's explicit send/stop controls. */
export const ConversationComposer = ({
  row,

  archived,
  disabled,
  modelMode,
  status,
  submission,
}: {
  row: TaskViewRow

  archived: boolean
  disabled: boolean
  modelMode: 'fake' | 'real'
  status: string
  submission: Pick<TaskSubmission, 'chatScope' | 'busy' | 'send'>
}): ReactElement => {
  const { chatScope, busy, send } = submission
  const draft = useStructuredDraft(chatScope)
  const task = row.task
  const plan = task.conversation?.plan
  const text = chatText(draft.document)
  const terminal = taskTerminal(task.phase)
  const canEdit = draft.ready && !busy && !archived
  const canAttach = canEdit
  const stoppable = task.compaction?.status === 'running' || ['ready', 'running', 'waiting', 'paused'].includes(task.phase)
  const canStop = stoppable && status !== 'stopping' && !disabled
  const { pending: attachmentsPending, notice: imageNotice } = attachmentSubmitState(draft.document, modelMode)
  const canSubmit = canEdit && !disabled && !attachmentsPending && !!text.trim()
  const attachment = useChatAttachments(chatScope, !canAttach)
  const [preview, setPreview] = useState<ChatReference | null>(null)
  /** Submit the current draft through the same queue/steer eligibility and authority boundary. */
  const submitTurn = (mode: 'queue' | 'steer'): void => {
    if (canSubmit) void send({ kind: 'submit_turn', text, mode, project_version: row.current_project_version, confirm: 'inherit_authority' })
  }
  /** Route toolbar and slash-command stops through the same current task eligibility. */
  const requestStop = (): void => {
    if (canStop) void send({ kind: 'stop' })
  }
  return (
    <>
      <form
        className="followup-composer"
        onSubmit={(event): void => {
          event.preventDefault()
          submitTurn('queue')
        }}
      >
        <ComposerEditor
          label="后续要求"
          attachments={
            <div className="chat-input-notes">
              <ChatAttachmentList items={draft.document.attachments} remove={attachment.remove} retry={attachment.retry} open={setPreview} />
            </div>
          }
          speech={<SpeechInput scope={chatScope} target="followup" disabled={!canEdit} maxLength={2000} />}
          id="followup"
          document={draft.document}
          onDocumentChange={draft.change}
          scope={chatScope}
          onFiles={canAttach ? attachment.intake : undefined}
          onAttach={canAttach ? attachment.intake : undefined}
          onReference={setPreview}
          onStop={canStop ? requestStop : undefined}
          commands={['plan', 'plan-off', 'compact']}
          maxLength={2000}
          required
          disabled={!canEdit}
          placeholder={terminal ? '继续这个会话…' : '补充要求，按发送顺序排队…'}
          toolbar={
            <>
              <ChatAttachmentButton count={draft.document.attachments.length} disabled={!canAttach} onAttach={(): void => attachment.intake()} />
              <span className="composer-context">
                <Monitor aria-hidden="true" />
                此电脑 · {modelMode === 'real' ? '真实模型' : '模拟模式'}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={plan?.active ? 'secondary' : 'ghost'}
                  disabled={disabled}
                  aria-label="切换规划模式"
                  aria-pressed={plan?.pending ? !plan.active : !!plan?.active}
                  onClick={(): void => {
                    void send({ kind: 'set_plan_mode', active: plan?.pending ? !!plan.active : !plan?.active })
                  }}
                >
                  {planModeLabel(plan)}
                </Button>
                {terminal ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={(): void => {
                      void newConversation(row.task.project_id)
                    }}
                  >
                    新会话
                  </Button>
                ) : null}
                {stoppable ? (
                  <Button type="button" size="icon" variant="outline" aria-label="停止当前执行" title="停止当前执行" disabled={!canStop} onClick={requestStop}>
                    <Square />
                  </Button>
                ) : null}
                {task.phase === 'running' ? (
                  <Button type="button" size="sm" variant="ghost" disabled={!canSubmit} onClick={(): void => submitTurn('steer')}>
                    引导
                  </Button>
                ) : null}
                <Button type="submit" size="icon" aria-label="发送后续要求" disabled={!canSubmit}>
                  {busy ? <LoaderCircle className="motion-safe:animate-spin" /> : <ArrowUp />}
                </Button>
              </div>
            </>
          }
        />
      </form>
      <DraftFeedback imageNotice={imageNotice} draft={draft} />
      <ChatFilePreview key={preview?.id ?? 'closed'} scope={chatScope} taskId={task.task_id} reference={preview} onClose={(): void => setPreview(null)} />
      <p className="composer-caption">
        {status === 'completed' ? <Check aria-hidden="true" /> : null}
        <span className="composer-shortcut">
          <kbd>Enter</kbd> 发送
        </span>
        <span className="composer-shortcut">
          <kbd>Shift + Enter</kbd> 换行
        </span>
        <span className="composer-shortcut">
          <kbd>/compact</kbd> 压缩上下文
        </span>
      </p>
      <p className="composer-caption-note">
        {status === 'stopping' ? '正在收敛，后续输入将在下一轮处理。' : null}
        排队在下一轮继续，引导在下一步加入；发送沿用此会话权限
      </p>
    </>
  )
}
