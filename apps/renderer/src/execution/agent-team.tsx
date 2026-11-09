import { useQuery } from '@tanstack/react-query'
import { localQueries, refreshLocalQuery } from '../app/query-client.ts'
import { usePageVisible } from '../hooks/background-activity.ts'
import { useResourceAccess } from '../resources/resource-catalog.ts'
import { teamMessageContent, teamMessageBytes, teamMessageLimit, type TeamAddress, type TeamAction, type TeamView, type TeamTaskView, type TeamReceipt } from '@workspace/contracts'
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type SubmitEvent } from 'react'

import { Button } from '@workspace/ui/components/button'
import { Badge } from '@workspace/ui/components/badge'
import { Input } from '@workspace/ui/components/input'
import { Textarea } from '@workspace/ui/components/textarea'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Empty, EmptyHeader, EmptyTitle } from '@workspace/ui/components/empty'
import { Skeleton } from '@workspace/ui/components/skeleton'

const taskLabels = { pending: '待认领', in_progress: '进行中', completed: '已完成', deleted: '已删除' }
const memberLabels = { provisioning: '创建中', active: '已创建', failed: '创建失败', running: '执行中', inactive: '空闲' }

/** Only authoritative rereads publish state; identity and request order discard late replies. */
export const AgentTeam = (address: TeamAddress): ReactElement => <AgentTeamPanel key={JSON.stringify([address.scopeId, address.generation, address.projectId, address.conversationId])} {...address} />

const AgentTeamPanel = ({ scopeId, generation, projectId, conversationId }: TeamAddress): ReactElement => {
  const visible = usePageVisible()
  const access = useResourceAccess(projectId)
  const queryKey = ['team', scopeId, generation, projectId, conversationId, access]
  const reading = useQuery(
    {
      queryKey,
      enabled: visible,
      staleTime: 0,
      refetchOnMount: true,
      queryFn: async ({ signal }): Promise<TeamView> => {
        signal.throwIfAborted()
        const next = await window.harness!.getTeam({ scopeId, generation, projectId, conversationId })
        signal.throwIfAborted()
        if (next.id !== conversationId) throw new Error('团队身份已变化，请刷新。')
        const current = localQueries.getQueryData<TeamView>(queryKey)
        return current && current.revision > next.revision ? current : next
      },
    },
    localQueries,
  )
  const view = reading.data
  const [operationError, setError] = useState('')
  const error = operationError || (reading.isError ? (reading.error instanceof Error ? reading.error.message : '团队读取失败。') : '')
  const [receipt, setReceipt] = useState<TeamReceipt | null>(null)
  const [pending, setPending] = useState(false)
  const [selected, setSelected] = useState('')
  const mounted = useRef(false)
  const identity = JSON.stringify(queryKey)
  const currentIdentity = useRef(identity)
  useLayoutEffect((): void => {
    currentIdentity.current = identity
  }, [identity])
  const refresh = (): void => {
    const query = localQueries.getQueryCache().find({ queryKey, exact: true })
    if (query) refreshLocalQuery(query)
  }
  useEffect(() => {
    mounted.current = true
    const unsubscribe = visible ? window.harness!.onTeamChanged(refresh) : undefined
    if (!visible && !localQueries.getQueryCache().find({ queryKey, exact: true })?.isActive()) void localQueries.cancelQueries({ queryKey, exact: true })
    return () => {
      mounted.current = false
      unsubscribe?.()
    }
  }, [scopeId, generation, projectId, conversationId, access, visible]) // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (action: TeamAction): Promise<void> => {
    setPending(true)
    setError('')
    setReceipt(null)
    try {
      const result = await window.harness!.actOnTeam({ scopeId, generation, projectId, conversationId, action })
      if (mounted.current && currentIdentity.current === identity && result.teamId === conversationId) setReceipt(result)
    } catch (error: unknown) {
      if (mounted.current && currentIdentity.current === identity) setError(error instanceof Error ? error.message : '操作未确认，请刷新核对。')
    } finally {
      if (mounted.current && currentIdentity.current === identity) {
        setPending(false)
        refresh()
      }
    }
  }
  const task = view?.tasks.find((task) => task.id === selected)
  const disabled = pending || !view?.mutable
  return (
    <section aria-label="Agent Teams" className="flex min-w-0 flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <h3>团队与任务板{view ? ` · r${view.revision}` : ''}</h3>
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => {
            setError('')
            refresh()
          }}
        >
          刷新团队
        </Button>
      </div>
      {error ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {receipt ? (
        <p role="status" className="text-sm break-words">
          {receipt.message}
          {view && view.revision > receipt.revision ? `（回执 r${receipt.revision}；团队已更新至 r${view.revision}，请以当前详情为准。）` : ''}
        </p>
      ) : null}
      {!view ? (
        <Skeleton className="h-20 w-full" />
      ) : (
        <>
          {view.reason ? (
            <Alert>
              <AlertDescription>{view.reason}</AlertDescription>
            </Alert>
          ) : null}
          <section aria-label="团队成员" className="flex flex-col gap-2">
            <h4 className="text-sm font-medium">成员</h4>
            <ul className="flex flex-col gap-3">
              {view.members.map((member) => (
                <li key={member.id} className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong>{member.name}</strong>
                    <Badge variant="outline">{member.role === 'lead' ? 'Lead' : memberLabels[member.phase]}</Badge>
                    <Badge variant="secondary">{memberLabels[member.status]}</Badge>
                  </div>
                  {member.role === 'teammate' ? <p className="text-sm break-words">{member.description}</p> : null}
                  {member.reason ? <p className="text-muted-foreground text-xs break-words">{member.reason}</p> : null}
                  {member.phase === 'active' && member.role === 'teammate' ? (
                    <details>
                      <summary className="cursor-pointer text-xs">消息与控制</summary>
                      <TeamMessageForm member={member} disabled={disabled} act={act} />
                    </details>
                  ) : null}
                </li>
              ))}
            </ul>
            <details>
              <summary className="cursor-pointer text-sm">添加队友</summary>
              <form
                className="mt-3 flex flex-col gap-3"
                onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
                  event.preventDefault()
                  const data = new FormData(event.currentTarget)
                  void act({ kind: 'spawn', expectedRevision: view.revision, name: String(data.get('name')), description: String(data.get('description')), prompt: String(data.get('prompt')) })
                }}
              >
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="teammate-name">队友名称</FieldLabel>
                    <Input id="teammate-name" name="name" placeholder="如 editor" pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={64} required disabled={disabled} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="teammate-description">职责</FieldLabel>
                    <Input id="teammate-description" name="description" maxLength={200} required disabled={disabled} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="teammate-prompt">初始任务</FieldLabel>
                    <Textarea id="teammate-prompt" name="prompt" maxLength={8000} required disabled={disabled} />
                  </Field>
                </FieldGroup>
                <Button disabled={disabled}>创建队友</Button>
              </form>
            </details>
          </section>
          <section aria-label="共享任务板" className="flex flex-col gap-3">
            <h4 className="text-sm font-medium">任务板</h4>
            <p className="text-muted-foreground text-xs">共用工作区。写入范围仅提示重叠；revision 只保护任务记录。</p>
            {view.tasks.length ? (
              <ul className="flex flex-col gap-2">
                {view.tasks.map((task) => (
                  <li key={task.id}>
                    <Button
                      className="h-auto w-full flex-wrap justify-start whitespace-normal"
                      variant={selected === task.id ? 'secondary' : 'outline'}
                      onClick={() => setSelected(task.id)}
                      aria-pressed={selected === task.id}
                    >
                      <span className="min-w-0 break-words">
                        {task.id} · {task.subject}
                      </span>
                      <span>
                        {taskLabels[task.status]} · {task.ownerName ?? '未分配'} · r{task.revision}
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>暂无团队任务</EmptyTitle>
                </EmptyHeader>
              </Empty>
            )}
            {task ? <TeamTaskDetail key={`${task.id}/${task.revision}`} task={task} view={view} disabled={disabled} act={act} /> : null}
            <details>
              <summary className="cursor-pointer text-sm">创建共享任务</summary>
              <form
                className="mt-3 flex flex-col gap-3"
                onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
                  event.preventDefault()
                  const data = new FormData(event.currentTarget)
                  void act({
                    kind: 'create',
                    expectedRevision: view.revision,
                    subject: String(data.get('subject')),
                    description: String(data.get('description')),
                    writeScopes: String(data.get('scopes') ?? '')
                      .split('\n')
                      .map((path) => path.trim())
                      .filter(Boolean),
                  })
                }}
              >
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="team-task-subject">任务标题</FieldLabel>
                    <Input id="team-task-subject" name="subject" maxLength={200} required disabled={disabled} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="team-task-description">任务说明</FieldLabel>
                    <Textarea id="team-task-description" name="description" maxLength={16384} required disabled={disabled} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="team-task-scopes">预计写入范围（每行一个相对路径）</FieldLabel>
                    <Textarea id="team-task-scopes" name="scopes" disabled={disabled} />
                  </Field>
                </FieldGroup>
                <Button disabled={disabled}>创建任务</Button>
              </form>
            </details>
          </section>
        </>
      )}
    </section>
  )
}

const TeamTaskDetail = ({ task, view, disabled, act }: { task: TeamTaskView; view: TeamView; disabled: boolean; act: (action: TeamAction) => Promise<void> }): ReactElement => {
  const [owner, setOwner] = useState(task.ownerName ?? '__unassigned__')
  const update = (fields: Omit<Extract<TeamAction, { kind: 'update' }>, 'kind' | 'taskId' | 'expectedRevision'>): void => {
    void act({ kind: 'update', taskId: task.id, expectedRevision: task.revision, ...fields })
  }
  return (
    <section aria-label="团队任务详情" className="flex min-w-0 flex-col gap-3 rounded-md border p-3">
      <h4>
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
            <Select value={owner} onValueChange={setOwner} disabled={disabled || task.status === 'completed'}>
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
          <Button size="sm" variant="outline" disabled={disabled || task.status === 'completed'} onClick={() => update({ action: 'reassign', ...(owner !== '__unassigned__' ? { owner } : {}) })}>
            确认改派
          </Button>
          <p className="text-muted-foreground text-xs">改派不停止旧 worker，也不启动新 owner；请使用队友的中断和发送消息操作协调。</p>
          <details>
            <summary className="cursor-pointer text-sm">编辑任务与依赖</summary>
            <form
              className="mt-3 flex flex-col gap-3"
              onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
                event.preventDefault()
                const data = new FormData(event.currentTarget)
                update({
                  action: 'edit',
                  subject: String(data.get('subject')),
                  description: String(data.get('description')),
                  writeScopes: String(data.get('scopes') ?? '')
                    .split('\n')
                    .map((path) => path.trim())
                    .filter(Boolean),
                })
              }}
            >
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="team-edit-subject">编辑标题</FieldLabel>
                  <Input id="team-edit-subject" name="subject" defaultValue={task.subject} maxLength={200} required disabled={disabled} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="team-edit-description">编辑说明</FieldLabel>
                  <Textarea id="team-edit-description" name="description" defaultValue={task.description} maxLength={16384} required disabled={disabled} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="team-edit-scopes">编辑写入范围</FieldLabel>
                  <Textarea id="team-edit-scopes" name="scopes" defaultValue={task.writeScopes.join('\n')} disabled={disabled} />
                </Field>
              </FieldGroup>
              <Button size="sm" disabled={disabled}>
                保存任务
              </Button>
            </form>
            <form
              className="mt-3 flex flex-col gap-3"
              onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
                event.preventDefault()
                update({
                  action: 'set_dependencies',
                  blockedBy: String(new FormData(event.currentTarget).get('dependencies') ?? '')
                    .split(',')
                    .map((id) => id.trim())
                    .filter(Boolean),
                })
              }}
            >
              <Field>
                <FieldLabel htmlFor="team-dependencies">依赖任务 ID（逗号分隔，留空清除）</FieldLabel>
                <Input id="team-dependencies" name="dependencies" defaultValue={task.blockedBy.join(', ')} disabled={disabled} />
              </Field>
              <Button size="sm" disabled={disabled}>
                保存依赖
              </Button>
            </form>
          </details>
        </>
      ) : null}
    </section>
  )
}

const TeamMessageForm = ({ member, disabled, act }: { member: TeamView['members'][number]; disabled: boolean; act: (action: TeamAction) => Promise<void> }): ReactElement => {
  const [message, setMessage] = useState('')
  const bytes = teamMessageBytes(teamMessageContent('lead', message))
  return (
    <form
      aria-label={`发送给 ${member.name}`}
      className="flex flex-col gap-2"
      onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
        event.preventDefault()
        if (!disabled && bytes <= teamMessageLimit && message.trim()) void act({ kind: 'message', target: member.name, message })
      }}
    >
      <Field>
        <FieldLabel htmlFor={`team-message-${member.id}`}>给 {member.name} 的消息</FieldLabel>
        <Textarea
          id={`team-message-${member.id}`}
          name="message"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          aria-describedby={`team-budget-${member.id}`}
          aria-invalid={bytes > teamMessageLimit}
          required
          disabled={disabled}
        />
        <p id={`team-budget-${member.id}`} role="status" className="text-muted-foreground text-xs">
          {bytes.toLocaleString()} / {teamMessageLimit.toLocaleString()} UTF-8 字节（含发送者前缀与 JSON）{bytes > teamMessageLimit ? '；已超限，请缩短消息，原文已保留。' : ''}
        </p>
      </Field>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={disabled || bytes > teamMessageLimit || !message.trim()}>
          发送消息
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={disabled || !member.resident}
          onClick={() => {
            void act({ kind: 'interrupt', target: member.name })
          }}
        >
          中断队友
        </Button>
      </div>
    </form>
  )
}
