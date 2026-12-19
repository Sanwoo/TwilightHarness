import { type ChatReference, type ChatScope, chatText } from '@workspace/shared/sessions'
import { type PlanProjection, type TaskViewRow, planModeLabel, taskTerminal } from '@workspace/shared/tasks'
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

interface ConversationComposerProps {
  row: TaskViewRow
  archived: boolean
  disabled: boolean
  modelMode: 'fake' | 'real'
  status: string
  submission: Pick<TaskSubmission, 'chatScope' | 'busy' | 'send'>
}

interface ComposerToolbarProps {
  plan: PlanProjection | undefined
  disabled: boolean
  canAttach: boolean
  attachmentCount: number
  canStop: boolean
  canSubmit: boolean
  stoppable: boolean
  terminal: boolean
  running: boolean
  modelMode: 'fake' | 'real'
  busy: boolean
  onAttach: () => void
  onChangePlan: (active: boolean) => void
  onNewConversation: () => void
  onRequestStop: () => void
  onSteer: () => void
}

const ComposerToolbar = ({
  plan,
  disabled,
  canAttach,
  attachmentCount,
  canStop,
  canSubmit,
  stoppable,
  terminal,
  running,
  modelMode,
  busy,
  onAttach,
  onChangePlan,
  onNewConversation,
  onRequestStop,
  onSteer,
}: ComposerToolbarProps): ReactElement => (
  <>
    <ChatAttachmentButton count={attachmentCount} disabled={!canAttach} onAttach={onAttach} />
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
        onClick={(): void => onChangePlan(plan?.pending ? !!plan.active : !plan?.active)}
      >
        {planModeLabel(plan)}
      </Button>
      {terminal ? (
        <Button type="button" size="sm" variant="outline" onClick={onNewConversation}>
          新会话
        </Button>
      ) : null}
      {stoppable ? (
        <Button type="button" size="icon" variant="outline" aria-label="停止当前执行" title="停止当前执行" disabled={!canStop} onClick={onRequestStop}>
          <Square />
        </Button>
      ) : null}
      {running ? (
        <Button type="button" size="sm" variant="ghost" disabled={!canSubmit} onClick={onSteer}>
          引导
        </Button>
      ) : null}
      <Button type="submit" size="icon" aria-label="发送后续要求" disabled={!canSubmit}>
        {busy ? <LoaderCircle className="motion-safe:animate-spin" /> : <ArrowUp />}
      </Button>
    </div>
  </>
)

interface ComposerFormProps {
  chatScope: ChatScope
  projectId: string
  draft: ReturnType<typeof useStructuredDraft>
  attachment: ReturnType<typeof useChatAttachments>
  canEdit: boolean
  canAttach: boolean
  canStop: boolean
  canSubmit: boolean
  stoppable: boolean
  terminal: boolean
  disabled: boolean
  busy: boolean
  modelMode: 'fake' | 'real'
  plan: PlanProjection | undefined
  running: boolean
  submitTurn: (mode: 'queue' | 'steer') => void
  requestStop: () => void
  setPreview: (reference: ChatReference | null) => void
  send: Pick<TaskSubmission, 'send'>['send']
}

const ComposerForm = (props: ComposerFormProps): ReactElement => (
  <form
    className="followup-composer"
    onSubmit={(event): void => {
      event.preventDefault()
      props.submitTurn('queue')
    }}
  >
    <ComposerEditor
      label="后续要求"
      attachments={
        <div className="chat-input-notes">
          <ChatAttachmentList items={props.draft.document.attachments} remove={props.attachment.remove} retry={props.attachment.retry} open={props.setPreview} />
        </div>
      }
      speech={<SpeechInput scope={props.chatScope} target="followup" disabled={!props.canEdit} maxLength={2000} />}
      id="followup"
      document={props.draft.document}
      onDocumentChange={props.draft.change}
      scope={props.chatScope}
      onFiles={props.canAttach ? props.attachment.intake : undefined}
      onAttach={props.canAttach ? props.attachment.intake : undefined}
      onReference={props.setPreview}
      onStop={props.canStop ? props.requestStop : undefined}
      commands={['plan', 'plan-off', 'compact']}
      maxLength={2000}
      required
      disabled={!props.canEdit}
      placeholder={props.terminal ? '继续这个会话…' : '补充要求，按发送顺序排队…'}
      toolbar={
        <ComposerToolbar
          plan={props.plan}
          disabled={props.disabled}
          canAttach={props.canAttach}
          attachmentCount={props.draft.document.attachments.length}
          canStop={props.canStop}
          canSubmit={props.canSubmit}
          stoppable={props.stoppable}
          terminal={props.terminal}
          running={props.running}
          modelMode={props.modelMode}
          busy={props.busy}
          onAttach={(): void => props.attachment.intake()}
          onChangePlan={(active): void => {
            void props.send({ kind: 'set_plan_mode', active })
          }}
          onNewConversation={(): void => {
            void newConversation(props.projectId)
          }}
          onRequestStop={props.requestStop}
          onSteer={(): void => props.submitTurn('steer')}
        />
      }
    />
  </form>
)

/** Render active send/stop captions and the shortcut legend without adding actions. */
const ComposerCaptions = ({ status }: { status: string }): ReactElement => (
  <>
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

/** Present one retained draft, its local attachments and the current task's explicit send/stop controls. */
export const ConversationComposer = ({ row, archived, disabled, modelMode, status, submission }: ConversationComposerProps): ReactElement => {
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
      <ComposerForm
        chatScope={chatScope}
        projectId={task.project_id}
        draft={draft}
        attachment={attachment}
        canEdit={canEdit}
        canAttach={canAttach}
        canStop={canStop}
        canSubmit={canSubmit}
        stoppable={stoppable}
        terminal={terminal}
        disabled={disabled}
        busy={busy}
        modelMode={modelMode}
        plan={plan}
        running={task.phase === 'running'}
        submitTurn={submitTurn}
        requestStop={requestStop}
        setPreview={setPreview}
        send={send}
      />
      <DraftFeedback imageNotice={imageNotice} draft={draft} />
      <ChatFilePreview key={preview?.id ?? 'closed'} scope={chatScope} taskId={task.task_id} reference={preview} onClose={(): void => setPreview(null)} />
      <ComposerCaptions status={status} />
    </>
  )
}
