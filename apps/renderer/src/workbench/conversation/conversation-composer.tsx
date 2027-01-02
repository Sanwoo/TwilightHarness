import { type ChatReference, type ChatScope, chatText } from '@workspace/shared/sessions'
import { type PlanProjection, type TaskViewRow, planModeLabel, taskTerminal } from '@workspace/shared/tasks'
import { Button } from '@workspace/ui/components/button'
import { TooltipHint } from '@workspace/ui/composites/tooltip-hint'
import { ArrowUp, ListTodo, LoaderCircle, Square, SquarePen } from 'lucide-react'
import { useContext, useState, type ReactElement } from 'react'
import { SpeechControl, SpeechPreview, SpeechProvider } from './speech/speech-input.tsx'
import { useStructuredDraft } from './editor/structured-drafts.ts'
import { DraftFeedback } from './draft-feedback.tsx'
import { ComposerCard } from './editor/composer-editor.tsx'

import { newConversation } from '../workspace-shell.ts'
import type { TaskSubmission } from '../execution/use-task-submission.ts'
import { attachmentSubmitState, useChatAttachments } from './editor/chat-attachment-state.ts'
import { ChatAttachmentButton, ChatAttachmentList, ChatFilePreview } from './editor/chat-attachments.tsx'
import { useModelPicker } from '../../settings/model-picker-hook.tsx'
import { ModelCatalogAlerts } from '../../settings/model-catalog-status.tsx'
import { TaskModelModeContext } from './task-conversation-state.ts'

interface ConversationComposerProps {
  row: TaskViewRow
  archived: boolean
  disabled: boolean
  readOnly: boolean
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
  busy: boolean
  onAttach: () => void
  onChangePlan: (active: boolean) => void
  onNewConversation: () => void
  onRequestStop: () => void
  onSteer: () => void
}

const ComposerLeading = ({
  plan,
  disabled,
  canAttach,
  attachmentCount,
  onAttach,
  onChangePlan,
}: Pick<ComposerToolbarProps, 'plan' | 'disabled' | 'canAttach' | 'attachmentCount' | 'onAttach' | 'onChangePlan'>): ReactElement => {
  const planLabel = planModeLabel(plan)
  const planHint = `切换规划模式 · 当前：${planLabel}`
  return (
    <>
      <ChatAttachmentButton count={attachmentCount} disabled={!canAttach} onAttach={onAttach} />
      <TooltipHint content={planHint}>
        <Button
          type="button"
          size="icon"
          variant={plan?.active ? 'secondary' : 'ghost'}
          disabled={disabled}
          aria-label="切换规划模式"
          aria-pressed={plan?.pending ? !plan.active : !!plan?.active}
          title={planHint}
          onClick={(): void => onChangePlan(plan?.pending ? !!plan.active : !plan?.active)}
        >
          <ListTodo aria-hidden="true" />
        </Button>
      </TooltipHint>
    </>
  )
}

const ComposerTrailing = ({
  canSubmit,
  canStop,
  stoppable,
  terminal,
  running,
  busy,
  onNewConversation,
  onRequestStop,
  onSteer,
}: Pick<ComposerToolbarProps, 'canSubmit' | 'canStop' | 'stoppable' | 'terminal' | 'running' | 'busy' | 'onNewConversation' | 'onRequestStop' | 'onSteer'>): ReactElement => (
  <>
    {terminal ? (
      <TooltipHint content="新会话">
        <Button type="button" size="icon" variant="ghost" aria-label="新会话" title="新会话" onClick={onNewConversation}>
          <SquarePen />
        </Button>
      </TooltipHint>
    ) : null}
    {stoppable ? (
      <TooltipHint content="停止当前执行">
        <Button type="button" size="icon" variant="outline" aria-label="停止当前执行" disabled={!canStop} onClick={onRequestStop}>
          <Square />
        </Button>
      </TooltipHint>
    ) : null}
    {running ? (
      <TooltipHint content="引导在下一步加入">
        <Button className="composer-steer-button" type="button" size="sm" variant="ghost" disabled={!canSubmit} onClick={onSteer}>
          引导
        </Button>
      </TooltipHint>
    ) : null}
    <SpeechControl />
    <Button className="composer-submit-button" type="submit" size="icon" aria-label="发送后续要求" disabled={!canSubmit}>
      {busy ? <LoaderCircle className="motion-safe:animate-spin" /> : <ArrowUp />}
    </Button>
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
  plan: PlanProjection | undefined
  running: boolean
  submitTurn: (mode: 'queue' | 'steer') => void
  requestStop: () => void
  setPreview: (reference: ChatReference | null) => void
  send: Pick<TaskSubmission, 'send'>['send']
  readOnly: boolean
  modelMode: 'real' | 'fake' | undefined
  modelPicker: ReturnType<typeof useModelPicker>
}

const ComposerForm = (props: ComposerFormProps): ReactElement => (
  <SpeechProvider scope={props.chatScope} target="followup" disabled={!props.canEdit} maxLength={2000}>
    <ComposerCard
      label="后续要求"
      attachments={<ChatAttachmentList items={props.draft.document.attachments} remove={props.attachment.remove} retry={props.attachment.retry} open={props.setPreview} />}
      aboveEditor={
        <>
          {props.readOnly || props.modelMode !== 'real' ? null : <ModelCatalogAlerts />}
          {props.modelPicker?.notices}
          <SpeechPreview />
        </>
      }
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
      leading={
        <>
          <ComposerLeading
            plan={props.plan}
            disabled={props.disabled}
            canAttach={props.canAttach}
            attachmentCount={props.draft.document.attachments.length}
            onAttach={(): void => props.attachment.intake()}
            onChangePlan={(active): void => {
              void props.send({ kind: 'set_plan_mode', active })
            }}
          />
          {props.modelPicker ? <div className="model-picker">{props.modelPicker.controls}</div> : null}
        </>
      }
      trailing={
        <ComposerTrailing
          canSubmit={props.canSubmit}
          canStop={props.canStop}
          stoppable={props.stoppable}
          terminal={props.terminal}
          running={props.running}
          busy={props.busy}
          onNewConversation={(): void => {
            void newConversation(props.projectId)
          }}
          onRequestStop={props.requestStop}
          onSteer={(): void => props.submitTurn('steer')}
        />
      }
      onSubmit={(): void => props.submitTurn('queue')}
    />
  </SpeechProvider>
)

/** Present one retained draft, its local attachments and the current task's explicit send/stop controls. */
export const ConversationComposer = ({ row, archived, disabled, readOnly, status, submission }: ConversationComposerProps): ReactElement => {
  const { chatScope, busy, send } = submission
  const draft = useStructuredDraft(chatScope)
  const task = row.task
  const plan = task.conversation?.plan
  const text = chatText(draft.document)
  const terminal = taskTerminal(task.phase)
  const canEdit = draft.ready && !busy && !archived && !readOnly
  const canAttach = canEdit
  const stoppable = task.compaction?.status === 'running' || ['ready', 'running', 'waiting', 'paused'].includes(task.phase)
  const canStop = stoppable && status !== 'stopping' && !disabled
  const attachment = useChatAttachments(chatScope, !canAttach)
  const { pending: attachmentsPending, notice: imageNotice } = attachmentSubmitState(draft.document, attachment.pending)
  const canSubmit = canEdit && !disabled && !attachmentsPending && !!text.trim()
  const [preview, setPreview] = useState<ChatReference | null>(null)
  const modelMode = useContext(TaskModelModeContext)
  const modelPicker = useModelPicker(task, !readOnly && modelMode === 'real')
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
        plan={plan}
        running={task.phase === 'running'}
        submitTurn={submitTurn}
        requestStop={requestStop}
        setPreview={setPreview}
        send={send}
        readOnly={readOnly}
        modelMode={modelMode}
        modelPicker={modelPicker}
      />
      <DraftFeedback imageNotice={imageNotice} draft={draft} />
      <ChatFilePreview key={preview?.id ?? 'closed'} scope={chatScope} taskId={task.task_id} reference={preview} onClose={(): void => setPreview(null)} />
    </>
  )
}
