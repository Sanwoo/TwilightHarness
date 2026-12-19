/** Goal status summary, action controls and editor form components. */
import type { GoalRef, GoalView, TaskCommand } from '@workspace/shared/tasks'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Badge } from '@workspace/ui/components/badge'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Textarea } from '@workspace/ui/components/textarea'
import type { ReactElement } from 'react'
import type { Draft } from '../../app/session-draft.ts'
import { DraftConflict } from '../../app/draft-conflict.tsx'
import { phases, type GoalDraft } from './goal-controls-state.ts'

type GoalSend = (action: TaskCommand['action']) => Promise<boolean>

const GoalEditButton = ({ goal, disabled, editing, draft }: { goal: GoalView; disabled: boolean; editing: boolean; draft: Draft<GoalDraft> }): ReactElement => (
  <Button
    variant="outline"
    size="sm"
    disabled={disabled || !!editing}
    onClick={(): void => {
      draft.change({ editor: { id: goal.id, revision: goal.revision }, objective: goal.objective, maxRounds: String(goal.maxGoalRounds) })
    }}
  >
    修改目标
  </Button>
)

const GoalPauseButton = ({ goal, disabled, send }: { goal: GoalView; disabled: boolean; send: GoalSend }): ReactElement => (
  <Button
    variant="outline"
    size="sm"
    disabled={disabled}
    onClick={(): void => {
      void send({ kind: 'manage_goal', change: { operation: 'pause', ref: { id: goal.id, revision: goal.revision } } })
    }}
  >
    暂停目标
  </Button>
)

const GoalResumeButton = ({ goal, disabled, send }: { goal: GoalView; disabled: boolean; send: GoalSend }): ReactElement => (
  <Button
    size="sm"
    disabled={disabled || goal.roundsStarted >= goal.maxGoalRounds}
    onClick={(): void => {
      void send({ kind: 'manage_goal', change: { operation: 'resume', ref: { id: goal.id, revision: goal.revision } } })
    }}
  >
    恢复并授权推进
  </Button>
)

const GoalCompletionButton = ({ goal, disabled, draft, send }: { goal: GoalView; disabled: boolean; draft: Draft<GoalDraft>; send: GoalSend }): ReactElement =>
  goal.phase !== 'complete' ? (
    <Button
      variant="outline"
      size="sm"
      disabled={disabled}
      onClick={(): void => {
        void send({ kind: 'manage_goal', change: { operation: 'complete', ref: { id: goal.id, revision: goal.revision } } })
      }}
    >
      标记完成
    </Button>
  ) : (
    <Button
      size="sm"
      disabled={disabled}
      onClick={(): void => {
        draft.change({ editor: 'create', objective: '', maxRounds: '256' })
      }}
    >
      新建目标
    </Button>
  )

const GoalActions = ({ goal, disabled, editing, draft, send }: { goal: GoalView; disabled: boolean; editing: boolean; draft: Draft<GoalDraft>; send: GoalSend }): ReactElement => (
  <div className="flex flex-wrap gap-2">
    <GoalEditButton goal={goal} disabled={disabled} editing={editing} draft={draft} />
    {goal.phase === 'active' ? <GoalPauseButton goal={goal} disabled={disabled} send={send} /> : null}
    {goal.phase !== 'complete' && (goal.phase !== 'active' || goal.activation === 'disarmed') ? <GoalResumeButton goal={goal} disabled={disabled} send={send} /> : null}
    <GoalCompletionButton goal={goal} disabled={disabled} draft={draft} send={send} />
  </div>
)

/** Current goal status, blocked reason and action row with round-limit guidance. */
export const GoalStatusSection = ({ goal, disabled, editing, draft, send }: { goal: GoalView; disabled: boolean; editing: boolean; draft: Draft<GoalDraft>; send: GoalSend }): ReactElement => (
  <section aria-label="目标状态" className="flex flex-col gap-3">
    <p className="break-words whitespace-pre-wrap">{goal.objective}</p>
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant="secondary">{phases[goal.phase]}</Badge>
      <span>自动推进：{goal.activation === 'armed' ? '已授权' : '未授权'}</span>
      <span>
        已启动 {goal.roundsStarted} / {goal.maxGoalRounds} 轮
      </span>
    </div>
    {goal.blockedReason ? (
      <Alert>
        <AlertDescription>
          {goal.blockedReason.message}（{goal.blockedReason.code}）
        </AlertDescription>
      </Alert>
    ) : null}
    <GoalActions goal={goal} disabled={disabled} editing={editing} draft={draft} send={send} />
    {goal.phase !== 'complete' && goal.roundsStarted >= goal.maxGoalRounds ? <p className="text-muted-foreground text-sm">轮数已到上限。继续前请修改轮数上限，再恢复目标。</p> : null}
  </section>
)

const GoalObjectiveField = ({ objective, disabled, draft }: { objective: string; disabled: boolean; draft: Draft<GoalDraft> }): ReactElement => (
  <Field>
    <FieldLabel htmlFor="goal-objective">目标内容</FieldLabel>
    <Textarea id="goal-objective" value={objective} onChange={(event): void => draft.change({ objective: event.target.value })} required maxLength={8000} disabled={disabled} />
  </Field>
)

const GoalMaxRoundsField = ({
  goal,
  creating,
  maxRounds,
  disabled,
  draft,
}: {
  goal?: GoalView | undefined
  creating: boolean
  maxRounds: string
  disabled: boolean
  draft: Draft<GoalDraft>
}): ReactElement => (
  <Field>
    <FieldLabel htmlFor="goal-max-rounds">自动轮数上限</FieldLabel>
    <Input
      id="goal-max-rounds"
      type="number"
      min={Math.max(1, creating ? 1 : (goal?.roundsStarted ?? 1))}
      max={Number.MAX_SAFE_INTEGER}
      step={1}
      value={maxRounds}
      onChange={(event): void => draft.change({ maxRounds: event.target.value })}
      required
      disabled={disabled}
    />
  </Field>
)

const GoalFormActions = ({
  goal,
  creating,
  conflict,
  objective,
  maxGoalRounds,
  disabled,
  draft,
}: {
  goal?: GoalView | undefined
  creating: boolean
  conflict: boolean
  objective: string
  maxGoalRounds: number
  disabled: boolean
  draft: Draft<GoalDraft>
}): ReactElement => (
  <div className="flex flex-wrap gap-2">
    <Button type="submit" disabled={disabled || !!conflict || !objective.trim() || !Number.isSafeInteger(maxGoalRounds) || maxGoalRounds < 1}>
      {creating ? '创建并授权推进' : '保存目标'}
    </Button>
    {goal ? (
      <Button type="button" variant="outline" onClick={(): void => draft.reset()}>
        取消编辑
      </Button>
    ) : null}
  </div>
)

/** Revision conflict notice offering reload or explicit rebase of the retained goal edit. */
export const GoalConflictNotice = ({ goal, disabled, draft }: { goal: GoalView; disabled: boolean; draft: Draft<GoalDraft> }): ReactElement => (
  <DraftConflict
    disabled={disabled}
    reload={() => draft.change({ editor: { id: goal.id, revision: goal.revision }, objective: goal.objective, maxRounds: String(goal.maxGoalRounds) })}
    rebase={() => draft.change({ editor: { id: goal.id, revision: goal.revision } })}
  />
)

/** Goal create/edit form with revision conflict guarding and explicit save acceptance handling. */
export const GoalEditorForm = ({
  goal,
  creating,
  editRef,
  conflict,
  objective,
  maxRounds,
  disabled,
  draft,
  send,
  onSaved,
}: {
  goal?: GoalView | undefined
  creating: boolean
  editRef?: GoalRef | undefined
  conflict: boolean
  objective: string
  maxRounds: string
  disabled: boolean
  draft: Draft<GoalDraft>
  send: GoalSend
  onSaved: () => void
}): ReactElement => {
  const maxGoalRounds = Number(maxRounds)
  return (
    <form
      onSubmit={(event): void => {
        event.preventDefault()
        if (conflict) return
        const change = creating ? { operation: 'create' as const, objective, maxGoalRounds } : editRef ? { operation: 'edit' as const, ref: editRef, objective, maxGoalRounds } : undefined
        if (change)
          void send({ kind: 'manage_goal', change }).then((accepted): void => {
            if (accepted) {
              draft.reset(draft.value)
              onSaved()
            }
          })
      }}
    >
      <FieldGroup>
        <GoalObjectiveField objective={objective} disabled={disabled} draft={draft} />
        <GoalMaxRoundsField goal={goal} creating={creating} maxRounds={maxRounds} disabled={disabled} draft={draft} />
        <GoalFormActions goal={goal} creating={creating} conflict={conflict} objective={objective} maxGoalRounds={maxGoalRounds} disabled={disabled} draft={draft} />
      </FieldGroup>
    </form>
  )
}
