import { useState, type ReactElement } from 'react'
import { Target } from 'lucide-react'
import type { GoalView, TaskCommand } from '@workspace/shared/tasks'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger } from '@workspace/ui/components/dialog'
import { createSessionDraft } from '../../app/session-draft.ts'
import { GoalConflictNotice, GoalEditorForm, GoalStatusSection } from './goal-controls-parts.tsx'
import { goalLabel, resolveGoalMode, type GoalDraft } from './goal-controls-state.ts'

const goalDrafts = createSessionDraft<GoalDraft>()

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
  goal?: GoalView | undefined
  disabled: boolean
  message: string
  error: boolean
  send: (action: TaskCommand['action']) => Promise<boolean>
  scope: LocalScopeInput
  sessionId: string
}): ReactElement => {
  const [open, setOpen] = useState(false)
  const draft = goalDrafts.useDraft(scope, sessionId, { editor: null, objective: '', maxRounds: '256' })
  const { objective, maxRounds } = draft.value
  const { editRef, editing, conflict, creating } = resolveGoalMode(goal, draft)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <Target data-icon="inline-start" />
          {goalLabel(goal)}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>持续目标</DialogTitle>
          <DialogDescription>目标在会话中保存，只有获得自动推进许可时才会继续下一轮。</DialogDescription>
        </DialogHeader>
        {goal ? <GoalStatusSection goal={goal} disabled={disabled} editing={editing} draft={draft} send={send} /> : null}
        {conflict && goal ? <GoalConflictNotice goal={goal} disabled={disabled} draft={draft} /> : null}
        {creating || editing ? (
          <GoalEditorForm
            goal={goal}
            creating={creating}
            editRef={editRef}
            conflict={conflict}
            objective={objective}
            maxRounds={maxRounds}
            disabled={disabled}
            draft={draft}
            send={send}
            onSaved={(): void => setOpen(false)}
          />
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
