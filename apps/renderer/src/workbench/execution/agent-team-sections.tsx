/** Presentational member, spawn-form, task-board and task-creation sections for agent teams. */
import type { TeamAction, TeamAddress, TeamReceipt, TeamTaskView, TeamView } from '@workspace/shared/tasks'
import { Badge } from '@workspace/ui/components/badge'
import { Button } from '@workspace/ui/components/button'
import { Empty, EmptyHeader, EmptyTitle } from '@workspace/ui/components/empty'
import { Disclosure } from '@workspace/ui/composites/disclosure'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Textarea } from '@workspace/ui/components/textarea'
import type { ReactElement, SubmitEvent } from 'react'
import type { Draft } from '../../app/session-draft.ts'
import { TeamMessageForm } from './agent-team-message-form.tsx'
import { memberLabels, taskLabels } from './agent-team-shared.ts'
import { TeamTaskDetail } from './agent-team-task-detail.tsx'

type TeamAct = (action: TeamAction) => Promise<TeamReceipt | null>
type CreationDraft = { name: string; description: string; prompt: string }
type TaskDraft = { subject: string; description: string; scopes: string }

/** Spawn form for adding a teammate with a retained draft and revision-checked submission. */
export const TeamCreationForm = ({ draft, revision, disabled, act }: { draft: Draft<CreationDraft>; revision: number; disabled: boolean; act: TeamAct }): ReactElement => (
  <Disclosure summary="添加队友" triggerClassName="cursor-pointer text-sm">
    <form
      className="mt-4 flex min-w-0 flex-col gap-4"
      onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
        event.preventDefault()
        void act({ kind: 'spawn', expectedRevision: revision, ...draft.value }).then((receipt): void => {
          if (receipt) draft.reset(draft.value)
        })
      }}
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="teammate-name">队友名称</FieldLabel>
          <Input
            id="teammate-name"
            name="name"
            value={draft.value.name}
            onChange={(event): void => draft.change({ name: event.target.value })}
            placeholder="如 editor"
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            maxLength={64}
            required
            disabled={disabled}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="teammate-description">职责</FieldLabel>
          <Input
            id="teammate-description"
            name="description"
            value={draft.value.description}
            onChange={(event): void => draft.change({ description: event.target.value })}
            maxLength={200}
            required
            disabled={disabled}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="teammate-prompt">初始任务</FieldLabel>
          <Textarea
            id="teammate-prompt"
            name="prompt"
            value={draft.value.prompt}
            onChange={(event): void => draft.change({ prompt: event.target.value })}
            maxLength={8000}
            required
            disabled={disabled}
          />
        </Field>
      </FieldGroup>
      <Button disabled={disabled}>创建队友</Button>
    </form>
  </Disclosure>
)

const TeamMemberCard = ({ address, member, disabled, act }: { address: TeamAddress; member: TeamView['members'][number]; disabled: boolean; act: TeamAct }): ReactElement => (
  <li className="flex min-w-0 flex-col gap-1">
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 font-medium wrap-anywhere">{member.name}</span>
      <Badge variant="outline">{member.role === 'lead' ? 'Lead' : memberLabels[member.phase]}</Badge>
      <Badge variant="secondary">{memberLabels[member.status]}</Badge>
    </div>
    {member.role === 'teammate' ? <p className="text-sm break-words">{member.description}</p> : null}
    {member.reason ? <p className="text-muted-foreground text-xs break-words">{member.reason}</p> : null}
    {member.phase === 'active' && member.role === 'teammate' ? (
      <Disclosure summary="消息与控制" triggerClassName="cursor-pointer text-xs">
        <TeamMessageForm address={address} member={member} disabled={disabled} act={act} />
      </Disclosure>
    ) : null}
  </li>
)

/** Member roster with per-member message controls and the add-teammate form. */
export const TeamMembersSection = ({
  address,
  view,
  disabled,
  act,
  creation,
}: {
  address: TeamAddress
  view: TeamView
  disabled: boolean
  act: TeamAct
  creation: Draft<CreationDraft>
}): ReactElement => (
  <section aria-label="团队成员" className="flex min-w-0 flex-col gap-4">
    <h4 className="text-sm font-medium">成员</h4>
    <ul className="team-members flex min-w-0 flex-col gap-4">
      {view.members.map((member) => (
        <TeamMemberCard key={member.id} address={address} member={member} disabled={disabled} act={act} />
      ))}
    </ul>
    <TeamCreationForm draft={creation} revision={view.revision} disabled={disabled} act={act} />
  </section>
)

const TeamTaskListItem = ({ task, selected, onSelect }: { task: TeamTaskView; selected: string; onSelect: (id: string) => void }): ReactElement => (
  <li>
    <Button
      className="h-auto w-full flex-col items-start gap-1 px-4 py-3 text-left wrap-anywhere whitespace-normal"
      variant={selected === task.id ? 'secondary' : 'outline'}
      onClick={() => onSelect(task.id)}
      aria-pressed={selected === task.id}
    >
      <span className="min-w-0 break-words">
        {task.id} · {task.subject}
      </span>
      <span className="text-muted-foreground text-xs font-normal">
        {taskLabels[task.status]} · {task.ownerName ?? '未分配'} · r{task.revision}
      </span>
    </Button>
  </li>
)

/** Task list with selected-state styling and empty-state copy. */
export const TeamTaskBoardList = ({ tasks, selected, onSelect }: { tasks: TeamTaskView[]; selected: string; onSelect: (id: string) => void }): ReactElement =>
  tasks.length ? (
    <ul className="flex flex-col gap-2">
      {tasks.map((task) => (
        <TeamTaskListItem key={task.id} task={task} selected={selected} onSelect={onSelect} />
      ))}
    </ul>
  ) : (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>暂无团队任务</EmptyTitle>
      </EmptyHeader>
    </Empty>
  )

/** Shared task creation form with newline-separated write scope parsing. */
export const TeamTaskCreateForm = ({ draft, revision, disabled, act }: { draft: Draft<TaskDraft>; revision: number; disabled: boolean; act: TeamAct }): ReactElement => (
  <Disclosure summary="创建共享任务" triggerClassName="cursor-pointer text-sm">
    <form
      className="mt-4 flex min-w-0 flex-col gap-4"
      onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
        event.preventDefault()
        void act({
          kind: 'create',
          expectedRevision: revision,
          subject: draft.value.subject,
          description: draft.value.description,
          writeScopes: draft.value.scopes
            .split('\n')
            .map((path) => path.trim())
            .filter(Boolean),
        }).then((receipt): void => {
          if (receipt) draft.reset(draft.value)
        })
      }}
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="team-task-subject">任务标题</FieldLabel>
          <Input
            id="team-task-subject"
            name="subject"
            value={draft.value.subject}
            onChange={(event): void => draft.change({ subject: event.target.value })}
            maxLength={200}
            required
            disabled={disabled}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="team-task-description">任务说明</FieldLabel>
          <Textarea
            id="team-task-description"
            name="description"
            value={draft.value.description}
            onChange={(event): void => draft.change({ description: event.target.value })}
            maxLength={16384}
            required
            disabled={disabled}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="team-task-scopes">预计写入范围（每行一个相对路径）</FieldLabel>
          <Textarea id="team-task-scopes" name="scopes" value={draft.value.scopes} onChange={(event): void => draft.change({ scopes: event.target.value })} disabled={disabled} />
        </Field>
      </FieldGroup>
      <Button disabled={disabled}>创建任务</Button>
    </form>
  </Disclosure>
)

/** Shared task board including selection detail and task creation forms. */
export const TeamTaskBoard = ({
  address,
  view,
  task,
  disabled,
  act,
  selected,
  onSelect,
  draft,
}: {
  address: TeamAddress
  view: TeamView
  task?: TeamTaskView | undefined
  disabled: boolean
  act: TeamAct
  selected: string
  onSelect: (id: string) => void
  draft: Draft<TaskDraft>
}): ReactElement => (
  <section aria-label="共享任务板" className="flex min-w-0 flex-col gap-4 border-t pt-6">
    <h4 className="text-sm font-medium">任务板</h4>
    <p className="text-muted-foreground text-xs">共用工作区。写入范围仅提示重叠；revision 只保护任务记录。</p>
    <TeamTaskBoardList tasks={view.tasks} selected={selected} onSelect={onSelect} />
    {task ? <TeamTaskDetail key={task.id} address={address} task={task} view={view} disabled={disabled} act={act} /> : null}
    <TeamTaskCreateForm draft={draft} revision={view.revision} disabled={disabled} act={act} />
  </section>
)
