import { type ReactElement } from 'react'
import { createSessionDraft } from '../../app/session-draft.ts'
import type { ChatScope, ConversationView } from '@workspace/shared/sessions'
import type { TaskCommand, TaskReceipt } from '@workspace/shared/tasks'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Textarea } from '@workspace/ui/components/textarea'
import { ConversationQueueItem } from './conversation-queue-item.tsx'

interface QueueEdit {
  id: string
  revision: number
  text: string
}

interface QueueDraft {
  active: string | null
  edits: Record<string, QueueEdit>
}

type QueueTurn = ConversationView['turns'][number]

interface ConversationQueueProps {
  scope: ChatScope
  conversation: ConversationView | undefined
  receipts: TaskReceipt[]
  disabled: boolean
  projectVersion: number
  running: boolean
  canResume: boolean
  send: (action: TaskCommand['action']) => Promise<boolean>
  restore: (text: string, chatInputId?: string) => void
}

const queueDrafts = createSessionDraft<QueueDraft>()

const isPendingTurn = (turn: QueueTurn, receipts: TaskReceipt[]): boolean =>
  receipts.some(
    ({ command, result }): boolean =>
      (command.action.kind === 'edit_turn' || command.action.kind === 'withdraw_turn' || command.action.kind === 'steer_turn') &&
      command.action.turn_id === turn.id &&
      result.status === 'applied' &&
      turn.revision <= command.action.turn_revision,
  )

const discardQueueEdit = (edit: QueueEdit, current: QueueDraft): QueueDraft =>
  current.edits[edit.id] === edit
    ? {
        active: current.active === edit.id ? null : current.active,
        edits: Object.fromEntries(Object.entries(current.edits).filter(([id]) => id !== edit.id)),
      }
    : current

const QueueHeader = ({ count, canResume, disabled, onResume }: { count: number; canResume: boolean; disabled: boolean; onResume: () => void }): ReactElement => (
  <div className="flex flex-wrap items-center justify-between gap-2">
    <h3 className="font-medium">发送队列 · {count}</h3>
    {canResume ? (
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onResume}>
        恢复队列
      </Button>
    ) : null}
  </div>
)

const QueueRetainedEdits = ({ retained, editing, onSelect }: { retained: QueueEdit[]; editing: QueueEdit | undefined; onSelect: (id: string) => void }): ReactElement => (
  <div className="flex flex-wrap gap-2" aria-label="未保存的队列编辑">
    {retained.map((edit) => (
      <Button key={edit.id} type="button" variant="ghost" size="sm" aria-pressed={editing?.id === edit.id} onClick={(): void => onSelect(edit.id)}>
        {edit.text.slice(0, 40) || '未保存编辑'}
      </Button>
    ))}
  </div>
)

interface QueueEditFormProps {
  editing: QueueEdit
  selected: QueueTurn | undefined
  disabled: boolean
  pending: boolean
  send: (action: TaskCommand['action']) => Promise<boolean>
  onChange: (edit: QueueEdit) => void
  onDiscard: (edit: QueueEdit) => void
  onRestore: (text: string) => void
}

const QueueEditForm = ({ editing, selected, disabled, pending, send, onChange, onDiscard, onRestore }: QueueEditFormProps): ReactElement => {
  const revision = selected?.text === editing.text ? selected.revision : editing.revision
  return (
    <Field>
      <FieldLabel htmlFor={`queue-${editing.id}`}>编辑排队要求</FieldLabel>
      {selected?.chatInputId ? <p>保存此处文本会移除本条要求的结构化引用与附件；需要保留时请先恢复草稿，再撤回重发。</p> : null}
      <Textarea id={`queue-${editing.id}`} value={editing.text} maxLength={2000} onChange={(event): void => onChange({ ...editing, revision, text: event.target.value })} />
      {selected?.status !== 'waiting' ? <p role="status">要求已领取或结束，无法修改原要求；未保存的编辑可恢复到输入框。</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={disabled || !editing.text.trim() || selected?.status !== 'waiting' || pending}
          onClick={(): void => {
            void send({ kind: 'edit_turn', turn_id: editing.id, turn_revision: revision, text: editing.text }).then((accepted): void => {
              if (accepted) onDiscard(editing)
            })
          }}
        >
          保存排队要求
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={(): void => onRestore(editing.text)}>
          恢复到输入框
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={(): void => onDiscard(editing)}>
          放弃修改
        </Button>
      </div>
    </Field>
  )
}

/** Render durable queue facts; only an unclaimed item offers edit/withdraw, with revision checks on the owner. */
export const ConversationQueue = (props: ConversationQueueProps): ReactElement | null => {
  const { scope, conversation, receipts, disabled, projectVersion, running, canResume, send, restore } = props
  const draft = queueDrafts.useDraft(scope, JSON.stringify([scope.projectId, scope.conversationId]), { active: null, edits: {} })
  const editing = draft.value.active ? draft.value.edits[draft.value.active] : undefined
  const selected = conversation?.turns.find((turn) => turn.id === editing?.id)
  const setEditing = (edit: QueueEdit): void => draft.change((current) => ({ active: edit.id, edits: { ...current.edits, [edit.id]: edit } }))
  const discard = (edit: QueueEdit): void => draft.change((current) => discardQueueEdit(edit, current))
  const rows = conversation?.turns.filter((turn): boolean => !['completed', 'consumed', 'withdrawn'].includes(turn.status)) ?? []
  const retained = Object.values(draft.value.edits)
  if (!rows.length && !retained.length) return null
  const resumable = !!conversation?.held && canResume && conversation.turns.some((turn) => turn.status === 'waiting' && turn.wakeup)
  const hasHiddenTurns = (conversation?.turnCount ?? 0) > (conversation?.turns.length ?? 0)
  return (
    <section aria-label="发送队列" className="conversation-queue flex max-h-64 min-w-0 flex-col gap-3 overflow-y-auto rounded-xl border p-3 text-sm">
      {hasHiddenTurns ? <p>还有已保存的历史要求，可在对话历史中读取；排队项随处理进度继续显示。</p> : null}
      <QueueHeader
        count={rows.length}
        canResume={resumable}
        disabled={disabled}
        onResume={(): void => {
          void send({ kind: 'resume_queue', project_version: projectVersion, confirm: 'inherit_authority' })
        }}
      />
      {conversation?.held ? <p role="status">队列已暂停。重启或执行失败后需重新确认；已领取的要求不可修改或撤回。</p> : null}
      <ol className="flex flex-col gap-2">
        {rows.map((turn): ReactElement => (
          <ConversationQueueItem
            key={turn.id}
            turn={turn}
            pending={isPendingTurn(turn, receipts)}
            disabled={disabled}
            running={running}
            held={!!conversation?.held}
            onEdit={(row): void => setEditing(draft.value.edits[row.id] ?? { id: row.id, revision: row.revision, text: row.text })}
            onSteer={(row): void => void send({ kind: 'steer_turn', turn_id: row.id, turn_revision: row.revision })}
            onWithdraw={(row): void => void send({ kind: 'withdraw_turn', turn_id: row.id, turn_revision: row.revision })}
            onRestore={(row): void => restore(row.text, row.chatInputId)}
          />
        ))}
      </ol>
      {retained.length ? <QueueRetainedEdits retained={retained} editing={editing} onSelect={(id): void => draft.change({ active: id })} /> : null}
      {editing ? (
        <QueueEditForm
          editing={editing}
          selected={selected}
          disabled={disabled}
          pending={selected ? isPendingTurn(selected, receipts) : false}
          send={send}
          onChange={setEditing}
          onDiscard={discard}
          onRestore={restore}
        />
      ) : null}
    </section>
  )
}
