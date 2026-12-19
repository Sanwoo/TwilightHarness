/** Presentational task facts, action buttons and update forms for team tasks. */
import type { TeamAction, TeamReceipt, TeamTaskView, TeamView } from '@workspace/shared/tasks'
import { Button } from '@workspace/ui/components/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Textarea } from '@workspace/ui/components/textarea'
import type { ReactElement, SubmitEvent } from 'react'
import { DraftConflict } from '../../app/draft-conflict.tsx'
import type { Draft } from '../../app/session-draft.ts'
import { taskLabels } from './agent-team-shared.ts'

/** Editable fields accepted by a revision-checked team task update. */
export type TeamTaskUpdate = Omit<Extract<TeamAction, { kind: 'update' }>, 'kind' | 'taskId' | 'expectedRevision'>

interface TaskDraftState {
  revision: number
  subject: string
  description: string
  scopes: string
}

interface DependencyDraftState {
  revision: number
  dependencies: string
}

interface OwnerDraftState {
  revision: number
  owner: string
}

interface TaskFormProps {
  task: TeamTaskView
  disabled: boolean
  act: (action: TeamAction) => Promise<TeamReceipt | null>
}

/** Read-only status, owner, revision and dependency facts for a team task. */
export const TeamTaskFacts = ({ task }: { task: TeamTaskView }): ReactElement => (
  <dl className="task-facts">
    <dt>状态</dt>
    <dd>{taskLabels[task.status]}</dd>
    <dt>Owner</dt>
    <dd>{task.ownerName ?? '未分配'}</dd>
    <dt>Revision</dt>
    <dd>r{task.revision}</dd>
    <dt>依赖</dt>
    <dd className="break-words">{task.blockedBy.join('、') || '无'}</dd>
    <dt>可认领</dt>
    <dd>{task.ready ? '是' : '否'}</dd>
  </dl>
)

/** Status transition buttons for claim, release, complete, reopen and delete. */
export const TeamTaskActions = ({ task, disabled, update }: { task: TeamTaskView; disabled: boolean; update: (fields: TeamTaskUpdate) => void }): ReactElement => (
  <div className="flex flex-wrap gap-2">
    <Button size="sm" disabled={disabled || !task.ready} onClick={() => update({ action: 'claim' })}>
      Lead 认领
    </Button>
    <Button size="sm" variant="outline" disabled={disabled || task.status !== 'in_progress'} onClick={() => update({ action: 'release' })}>
      释放
    </Button>
    <Button size="sm" variant="outline" disabled={disabled || task.status !== 'in_progress'} onClick={() => update({ action: 'complete' })}>
      完成
    </Button>
    <Button size="sm" variant="outline" disabled={disabled || task.status !== 'completed'} onClick={() => update({ action: 'reopen' })}>
      重新打开
    </Button>
    <Button size="sm" variant="ghost" disabled={disabled} onClick={() => update({ action: 'delete' })}>
      删除任务
    </Button>
  </div>
)

/** Owner reassignment selector, conflict recovery and explicit confirmation action. */
export const TeamTaskOwnerEditor = ({ task, view, disabled, ownership, act }: TaskFormProps & { view: TeamView; ownership: Draft<OwnerDraftState> }): ReactElement => {
  const { owner } = ownership.value
  const conflict = ownership.edited && ownership.value.revision !== task.revision
  return (
    <>
      <Field>
        <FieldLabel htmlFor="team-task-owner">改派给</FieldLabel>
        <Select value={owner} onValueChange={(owner) => ownership.change({ owner })} disabled={disabled || task.status === 'completed'}>
          <SelectTrigger id="team-task-owner">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="__unassigned__">不分配</SelectItem>
              {view.members
                .filter((member) => member.phase === 'active')
                .map((member) => (
                  <SelectItem key={member.id} value={member.name}>
                    {member.name}
                  </SelectItem>
                ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
      {conflict ? <DraftConflict disabled={disabled} reload={() => ownership.reset()} rebase={() => ownership.change({ revision: task.revision })} /> : null}
      <Button
        size="sm"
        variant="outline"
        disabled={disabled || conflict || task.status === 'completed'}
        onClick={() => {
          void act({ kind: 'update', taskId: task.id, expectedRevision: ownership.value.revision, action: 'reassign', ...(owner !== '__unassigned__' ? { owner } : {}) }).then((receipt) => {
            if (receipt) ownership.reset(ownership.value)
          })
        }}
      >
        确认改派
      </Button>
      <p className="text-muted-foreground text-xs">改派不停止旧 worker，也不启动新 owner；请使用队友的中断和发送消息操作协调。</p>
    </>
  )
}

/** Subject, description and write-scope edit form with explicit revision conflict handling. */
export const TeamTaskEditForm = ({ task, disabled, act, draft }: TaskFormProps & { draft: Draft<TaskDraftState> }): ReactElement => {
  const conflict = draft.edited && draft.value.revision !== task.revision
  return (
    <>
      {conflict ? <DraftConflict disabled={disabled} reload={() => draft.reset()} rebase={() => draft.change({ revision: task.revision })} /> : null}
      <form
        className="mt-4 flex min-w-0 flex-col gap-4"
        onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
          event.preventDefault()
          if (conflict) return
          void act({
            kind: 'update',
            taskId: task.id,
            expectedRevision: draft.value.revision,
            action: 'edit',
            subject: draft.value.subject,
            description: draft.value.description,
            writeScopes: draft.value.scopes
              .split('\n')
              .map((path) => path.trim())
              .filter(Boolean),
          }).then((receipt) => {
            if (receipt) draft.reset(draft.value)
          })
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="team-edit-subject">编辑标题</FieldLabel>
            <Input id="team-edit-subject" name="subject" value={draft.value.subject} onChange={(event) => draft.change({ subject: event.target.value })} maxLength={200} required disabled={disabled} />
          </Field>
          <Field>
            <FieldLabel htmlFor="team-edit-description">编辑说明</FieldLabel>
            <Textarea
              id="team-edit-description"
              name="description"
              value={draft.value.description}
              onChange={(event) => draft.change({ description: event.target.value })}
              maxLength={16384}
              required
              disabled={disabled}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="team-edit-scopes">编辑写入范围</FieldLabel>
            <Textarea id="team-edit-scopes" name="scopes" value={draft.value.scopes} onChange={(event) => draft.change({ scopes: event.target.value })} disabled={disabled} />
          </Field>
        </FieldGroup>
        <Button size="sm" disabled={disabled || conflict}>
          保存任务
        </Button>
      </form>
    </>
  )
}

/** Comma-separated dependency edit form with explicit revision conflict handling. */
export const TeamTaskDependencyForm = ({ task, disabled, act, dependencies }: TaskFormProps & { dependencies: Draft<DependencyDraftState> }): ReactElement => {
  const conflict = dependencies.edited && dependencies.value.revision !== task.revision
  return (
    <>
      {conflict ? <DraftConflict disabled={disabled} reload={() => dependencies.reset()} rebase={() => dependencies.change({ revision: task.revision })} /> : null}
      <form
        className="mt-4 flex min-w-0 flex-col gap-4"
        onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
          event.preventDefault()
          if (conflict) return
          void act({
            kind: 'update',
            taskId: task.id,
            expectedRevision: dependencies.value.revision,
            action: 'set_dependencies',
            blockedBy: dependencies.value.dependencies
              .split(',')
              .map((id) => id.trim())
              .filter(Boolean),
          }).then((receipt) => {
            if (receipt) dependencies.reset(dependencies.value)
          })
        }}
      >
        <Field>
          <FieldLabel htmlFor="team-dependencies">依赖任务 ID（逗号分隔，留空清除）</FieldLabel>
          <Input
            id="team-dependencies"
            name="dependencies"
            value={dependencies.value.dependencies}
            onChange={(event) => dependencies.change({ dependencies: event.target.value })}
            disabled={disabled}
          />
        </Field>
        <Button size="sm" disabled={disabled || conflict}>
          保存依赖
        </Button>
      </form>
    </>
  )
}
