import { useState, type ReactElement } from 'react'
import { Target } from 'lucide-react'
import type { GoalView, GoalRef, TaskCommand, LocalScopeInput } from '@workspace/shared'
import { Button } from '@workspace/ui/components/button'
import { Badge } from '@workspace/ui/components/badge'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger } from '@workspace/ui/components/dialog'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Textarea } from '@workspace/ui/components/textarea'
import { Input } from '@workspace/ui/components/input'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { createSessionDraft } from '../../app/session-draft.ts'
import { DraftConflict } from '../../app/draft-conflict.tsx'

const goalDrafts = createSessionDraft<{ editor: GoalRef | 'create' | null; objective: string; maxRounds: string }>()

const phases: Record<GoalView['phase'], string> = { active: '进行中', paused: '已暂停', blocked: '受阻', complete: '已完成' }

/** Goal status is explicit Session state; finishing an ordinary reply leaves it unchanged. */
export const GoalControls = ({
  goal,
  disabled,
  message,
  error,
  send,
  scope,
  sessionId,
}: {
  goal?: GoalView
  disabled: boolean
  message: string
  error: boolean
  send: (action: TaskCommand['action']) => Promise<boolean>
  scope: LocalScopeInput
  sessionId: string
}): ReactElement => {
  const [open, setOpen] = useState(false)
  const draft = goalDrafts.useDraft(scope, sessionId, { editor: null, objective: '', maxRounds: '256' })
  const { editor, objective, maxRounds } = draft.value
  const maxGoalRounds = Number(maxRounds)
  const editRef = editor && editor !== 'create' ? editor : undefined
  const editing = editRef && goal?.id === editRef.id
  const conflict = editing && goal.revision !== editRef.revision
  const creating = !goal || (editor === 'create' && goal.phase === 'complete')
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <Target data-icon="inline-start" />
          {goal ? `目标 · ${phases[goal.phase]} · ${goal.roundsStarted}/${goal.maxGoalRounds}` : '持续目标'}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>持续目标</DialogTitle>
          <DialogDescription>目标在会话中保存，只有获得自动推进许可时才会继续下一轮。</DialogDescription>
        </DialogHeader>
        {goal ? (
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
            <div className="flex flex-wrap gap-2">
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
              {goal.phase === 'active' ? (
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
              ) : null}
              {goal.phase !== 'complete' && (goal.phase !== 'active' || goal.activation === 'disarmed') ? (
                <Button
                  size="sm"
                  disabled={disabled || goal.roundsStarted >= goal.maxGoalRounds}
                  onClick={(): void => {
                    void send({ kind: 'manage_goal', change: { operation: 'resume', ref: { id: goal.id, revision: goal.revision } } })
                  }}
                >
                  恢复并授权推进
                </Button>
              ) : null}
              {goal.phase !== 'complete' ? (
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
              )}
            </div>
            {goal.phase !== 'complete' && goal.roundsStarted >= goal.maxGoalRounds ? <p className="text-muted-foreground text-sm">轮数已到上限。继续前请修改轮数上限，再恢复目标。</p> : null}
          </section>
        ) : null}
        {conflict ? (
          <DraftConflict
            disabled={disabled}
            reload={() => draft.change({ editor: { id: goal.id, revision: goal.revision }, objective: goal.objective, maxRounds: String(goal.maxGoalRounds) })}
            rebase={() => draft.change({ editor: { id: goal.id, revision: goal.revision } })}
          />
        ) : null}
        {creating || editing ? (
          <form
            onSubmit={(event): void => {
              event.preventDefault()
              if (conflict) return
              const change = creating ? { operation: 'create' as const, objective, maxGoalRounds } : editRef ? { operation: 'edit' as const, ref: editRef, objective, maxGoalRounds } : undefined
              if (change)
                void send({ kind: 'manage_goal', change }).then((accepted): void => {
                  if (accepted) {
                    draft.reset(draft.value)
                    setOpen(false)
                  }
                })
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="goal-objective">目标内容</FieldLabel>
                <Textarea id="goal-objective" value={objective} onChange={(event): void => draft.change({ objective: event.target.value })} required maxLength={8000} disabled={disabled} />
              </Field>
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
            </FieldGroup>
          </form>
        ) : null}
        {message ? (
          <p role={error ? 'alert' : 'status'} className="text-sm">
            {message}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
