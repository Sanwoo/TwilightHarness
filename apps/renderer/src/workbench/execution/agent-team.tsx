import type { TeamAction, TeamAddress, TeamReceipt, TeamView } from '@workspace/shared'
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type SubmitEvent } from 'react'
import { localQueries, refreshLocalQuery, useLocalQuery } from '../../app/query-client.ts'
import { usePageVisible } from '../../hooks/use-page-visible.ts'
import { useResourceAccess } from '../resources/resource-catalog.ts'

import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Badge } from '@workspace/ui/components/badge'
import { Button } from '@workspace/ui/components/button'
import { Empty, EmptyHeader, EmptyTitle } from '@workspace/ui/components/empty'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Textarea } from '@workspace/ui/components/textarea'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { createSessionDraft } from '../../app/session-draft.ts'
import { TeamMessageForm } from './agent-team-message-form.tsx'
import { memberLabels, taskLabels } from './agent-team-shared.ts'
import { TeamTaskDetail } from './agent-team-task-detail.tsx'

const creationDrafts = createSessionDraft<{ name: string; description: string; prompt: string }>()
const newTaskDrafts = createSessionDraft<{ subject: string; description: string; scopes: string }>()

/** Only authoritative rereads publish state; identity and request order discard late replies. */
export const AgentTeam = (address: TeamAddress): ReactElement => {
  const access = useResourceAccess(address.projectId)
  return <AgentTeamPanel key={JSON.stringify([address.scopeId, address.generation, address.projectId, address.conversationId, access])} {...address} access={access} />
}

const AgentTeamPanel = ({ scopeId, generation, projectId, conversationId, access }: TeamAddress & { access: string }): ReactElement => {
  const address = { scopeId, generation, projectId, conversationId }
  const draftIdentity = JSON.stringify([projectId, conversationId])
  const creation = creationDrafts.useDraft(address, draftIdentity, { name: '', description: '', prompt: '' })
  const newTask = newTaskDrafts.useDraft(address, draftIdentity, { subject: '', description: '', scopes: '' })
  const visible = usePageVisible()
  const queryKey = ['team', scopeId, generation, projectId, conversationId, access]
  const reading = useLocalQuery({
    queryKey,
    enabled: visible,
    read: async (): Promise<TeamView> => {
      const next = await window.harness!.getTeam({ scopeId, generation, projectId, conversationId })
      if (next.id !== conversationId) throw new Error('团队身份已变化，请刷新。')
      const current = localQueries.getQueryData<TeamView>(queryKey)
      return current && current.revision > next.revision ? current : next
    },
  })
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
    return () => {
      mounted.current = false
      unsubscribe?.()
    }
  }, [scopeId, generation, projectId, conversationId, access, visible]) // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (action: TeamAction): Promise<TeamReceipt | null> => {
    setPending(true)
    setError('')
    setReceipt(null)
    try {
      const result = await window.harness!.actOnTeam({ scopeId, generation, projectId, conversationId, action })
      if (!mounted.current || currentIdentity.current !== identity || result.teamId !== conversationId) return null
      setReceipt(result)
      return result
    } catch (error: unknown) {
      if (mounted.current && currentIdentity.current === identity) setError(error instanceof Error ? error.message : '操作未确认，请刷新核对。')
      return null
    } finally {
      if (mounted.current && currentIdentity.current === identity) {
        await reading.refetch()
        if (mounted.current && currentIdentity.current === identity) setPending(false)
      }
    }
  }
  const task = view?.tasks.find((task) => task.id === selected)
  const disabled = pending || !view?.mutable
  return (
    <section aria-label="Agent Teams" className="agent-team flex min-w-0 flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-medium">团队与任务板{view ? ` · r${view.revision}` : ''}</h3>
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
          <section aria-label="团队成员" className="flex min-w-0 flex-col gap-4">
            <h4 className="text-sm font-medium">成员</h4>
            <ul className="team-members flex min-w-0 flex-col gap-4">
              {view.members.map((member) => (
                <li key={member.id} className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 font-medium wrap-anywhere">{member.name}</span>
                    <Badge variant="outline">{member.role === 'lead' ? 'Lead' : memberLabels[member.phase]}</Badge>
                    <Badge variant="secondary">{memberLabels[member.status]}</Badge>
                  </div>
                  {member.role === 'teammate' ? <p className="text-sm break-words">{member.description}</p> : null}
                  {member.reason ? <p className="text-muted-foreground text-xs break-words">{member.reason}</p> : null}
                  {member.phase === 'active' && member.role === 'teammate' ? (
                    <details>
                      <summary className="cursor-pointer text-xs">消息与控制</summary>
                      <TeamMessageForm address={address} member={member} disabled={disabled} act={act} />
                    </details>
                  ) : null}
                </li>
              ))}
            </ul>
            <details>
              <summary className="cursor-pointer text-sm">添加队友</summary>
              <form
                className="mt-4 flex min-w-0 flex-col gap-4"
                onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
                  event.preventDefault()
                  void act({ kind: 'spawn', expectedRevision: view.revision, ...creation.value }).then((receipt): void => {
                    if (receipt) creation.reset(creation.value)
                  })
                }}
              >
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="teammate-name">队友名称</FieldLabel>
                    <Input
                      id="teammate-name"
                      name="name"
                      value={creation.value.name}
                      onChange={(event): void => creation.change({ name: event.target.value })}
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
                      value={creation.value.description}
                      onChange={(event): void => creation.change({ description: event.target.value })}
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
                      value={creation.value.prompt}
                      onChange={(event): void => creation.change({ prompt: event.target.value })}
                      maxLength={8000}
                      required
                      disabled={disabled}
                    />
                  </Field>
                </FieldGroup>
                <Button disabled={disabled}>创建队友</Button>
              </form>
            </details>
          </section>
          <section aria-label="共享任务板" className="flex min-w-0 flex-col gap-4 border-t pt-6">
            <h4 className="text-sm font-medium">任务板</h4>
            <p className="text-muted-foreground text-xs">共用工作区。写入范围仅提示重叠；revision 只保护任务记录。</p>
            {view.tasks.length ? (
              <ul className="flex flex-col gap-2">
                {view.tasks.map((task) => (
                  <li key={task.id}>
                    <Button
                      className="h-auto w-full flex-col items-start gap-1 px-4 py-3 text-left wrap-anywhere whitespace-normal"
                      variant={selected === task.id ? 'secondary' : 'outline'}
                      onClick={() => setSelected(task.id)}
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
                ))}
              </ul>
            ) : (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>暂无团队任务</EmptyTitle>
                </EmptyHeader>
              </Empty>
            )}
            {task ? <TeamTaskDetail key={task.id} address={{ scopeId, generation, projectId, conversationId }} task={task} view={view} disabled={disabled} act={act} /> : null}
            <details>
              <summary className="cursor-pointer text-sm">创建共享任务</summary>
              <form
                className="mt-4 flex min-w-0 flex-col gap-4"
                onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
                  event.preventDefault()
                  void act({
                    kind: 'create',
                    expectedRevision: view.revision,
                    subject: newTask.value.subject,
                    description: newTask.value.description,
                    writeScopes: newTask.value.scopes
                      .split('\n')
                      .map((path) => path.trim())
                      .filter(Boolean),
                  }).then((receipt): void => {
                    if (receipt) newTask.reset(newTask.value)
                  })
                }}
              >
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="team-task-subject">任务标题</FieldLabel>
                    <Input
                      id="team-task-subject"
                      name="subject"
                      value={newTask.value.subject}
                      onChange={(event): void => newTask.change({ subject: event.target.value })}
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
                      value={newTask.value.description}
                      onChange={(event): void => newTask.change({ description: event.target.value })}
                      maxLength={16384}
                      required
                      disabled={disabled}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="team-task-scopes">预计写入范围（每行一个相对路径）</FieldLabel>
                    <Textarea id="team-task-scopes" name="scopes" value={newTask.value.scopes} onChange={(event): void => newTask.change({ scopes: event.target.value })} disabled={disabled} />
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
