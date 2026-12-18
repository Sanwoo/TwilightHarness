import type { TeamAction, TeamAddress, TeamReceipt, TeamTaskView, TeamView } from '@workspace/shared'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Textarea } from '@workspace/ui/components/textarea'
import type { ReactElement, SubmitEvent } from 'react'
import { DraftConflict } from '../../app/draft-conflict.tsx'
import { dependencyDrafts, ownerDrafts, taskDrafts, taskLabels } from './agent-team-shared.ts'

export const TeamTaskDetail = ({
  address,
  task,
  view,
  disabled,
  act,
}: {
  address: TeamAddress
  task: TeamTaskView
  view: TeamView
  disabled: boolean
  act: (action: TeamAction) => Promise<TeamReceipt | null>
}): ReactElement => {
  const identity = JSON.stringify([address.projectId, address.conversationId, task.id])
  const draft = taskDrafts.useDraft(address, identity, { revision: task.revision, subject: task.subject, description: task.description, scopes: task.writeScopes.join('\n') })
  const dependencies = dependencyDrafts.useDraft(address, identity, { revision: task.revision, dependencies: task.blockedBy.join(', ') })
  const ownership = ownerDrafts.useDraft(address, identity, { revision: task.revision, owner: task.ownerName ?? '__unassigned__' })
  const conflict = draft.edited && draft.value.revision !== task.revision
  const dependencyConflict = dependencies.edited && dependencies.value.revision !== task.revision
  const ownerConflict = ownership.edited && ownership.value.revision !== task.revision
  const { owner } = ownership.value
  const update = (fields: Omit<Extract<TeamAction, { kind: 'update' }>, 'kind' | 'taskId' | 'expectedRevision'>): void => {
    void act({ kind: 'update', taskId: task.id, expectedRevision: task.revision, ...fields })
  }
  return (
    <section aria-label="团队任务详情" className="flex min-w-0 flex-col gap-4 rounded-xl border p-4">
      <h4 className="font-medium wrap-anywhere">
        {task.id} · {task.subject}
      </h4>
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
      <p className="text-sm break-words whitespace-pre-wrap">{task.description}</p>
      <p className="text-sm break-words">写入范围：{task.writeScopes.join('、') || '未声明'}</p>
      {task.writeScopeWarnings.map((warning) => (
        <Alert key={warning}>
          <AlertDescription>{warning}</AlertDescription>
        </Alert>
      ))}
      {task.status !== 'deleted' ? (
        <>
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
          {ownerConflict ? <DraftConflict disabled={disabled} reload={() => ownership.reset()} rebase={() => ownership.change({ revision: task.revision })} /> : null}
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || ownerConflict || task.status === 'completed'}
            onClick={() => {
              void act({ kind: 'update', taskId: task.id, expectedRevision: ownership.value.revision, action: 'reassign', ...(owner !== '__unassigned__' ? { owner } : {}) }).then((receipt) => {
                if (receipt) ownership.reset(ownership.value)
              })
            }}
          >
            确认改派
          </Button>
          <p className="text-muted-foreground text-xs">改派不停止旧 worker，也不启动新 owner；请使用队友的中断和发送消息操作协调。</p>
          <details>
            <summary className="cursor-pointer text-sm">编辑任务与依赖</summary>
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
                  <Input
                    id="team-edit-subject"
                    name="subject"
                    value={draft.value.subject}
                    onChange={(event) => draft.change({ subject: event.target.value })}
                    maxLength={200}
                    required
                    disabled={disabled}
                  />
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
            {dependencyConflict ? <DraftConflict disabled={disabled} reload={() => dependencies.reset()} rebase={() => dependencies.change({ revision: task.revision })} /> : null}
            <form
              className="mt-4 flex min-w-0 flex-col gap-4"
              onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
                event.preventDefault()
                if (dependencyConflict) return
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
              <Button size="sm" disabled={disabled || dependencyConflict}>
                保存依赖
              </Button>
            </form>
          </details>
        </>
      ) : null}
    </section>
  )
}
