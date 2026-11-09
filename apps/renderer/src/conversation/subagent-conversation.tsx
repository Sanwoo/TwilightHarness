import { confirmChildReceipt } from '../execution/child-continuation.ts'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { Resource, ResourceScope, TaskInput, TaskReceipt, TaskView } from '@workspace/contracts'
import { Button } from '@workspace/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@workspace/ui/components/collapsible'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Textarea } from '@workspace/ui/components/textarea'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { useSubagentDirectory } from '../sessions/use-subagent-directory.ts'
import { useWorkbench, refreshWorkbench } from '../app/workbench-state.ts'
import { useLocalView } from '../app/local-state.ts'
import { useConversationHistory } from './use-conversation-history.ts'
import { HistoryRequestContext, HistoryExpansionContext } from './conversation-history-context.ts'
import { ConversationHistoryViewport } from './conversation-history-viewport.tsx'
import { ConversationTurn } from './conversation-turn.tsx'
import { ToolOutcomes } from '../execution/execution-activity.tsx'
import { ModelRetryStatus } from '../execution/model-retry-status.tsx'
import { conversationEntries, conversationTurns, childPhaseLabels } from '../execution/task-presentation.ts'
import { roleLabels } from '../sessions/task-label.ts'
import { useRetainedResource, useResourceState, resourceViewKey, changeResourceLayout, openResource, resourceSessionKey } from '../resources/resource-state.ts'

/** Host an addressed actor using the same history, messages, process and stream readers as the parent. */
export const SubagentConversation = ({ scope, resource, visible = true }: { scope: ResourceScope; resource: Extract<Resource, { kind: 'subagent' }>; visible?: boolean }): ReactElement => {
  const input = { ...scope, taskId: resource.taskId, taskVersion: resource.taskVersion, child: { id: resource.id, attempt: resource.attempt } }
  const directory = useSubagentDirectory({ ...scope, taskId: resource.taskId, taskVersion: resource.taskVersion }, visible)
  const child = directory.rows.find((row): boolean => row.id === resource.id)
  const connected = useWorkbench((state) => state.snapshot?.connected ?? false)
  const access = useWorkbench((state) => state.snapshot?.projectAccess[scope.projectId] ?? '')
  const revision = useWorkbench((state) => state.snapshot?.localTasks.find((row): boolean => row.taskId === resource.taskId)?.revision)
  const [{ text, delivery, pending }, retain] = useRetainedResource(scope, resource)
  const viewKey = resourceViewKey(scope, resource)
  const retention = useMemo(
    () => ({ load: () => useResourceState.getState().views[viewKey]?.anchor ?? null, save: (anchor: import('@workspace/contracts').ReadingAnchor) => retain({ anchor }) }),
    [viewKey, retain],
  )
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const sending = useRef(false)
  const canRead = !!child?.capability.history
  const { viewport: viewportRef, ...reading } = useConversationHistory(input, access, undefined, visible && canRead, revision, retention)
  const current = child?.attempt === resource.attempt
  const continuable = current && !!child?.capability.continuable && connected && !busy
  const receipt = useWorkbench((state) => (pending ? state.snapshot?.control?.commands.find((item): boolean => item.command.command_id === pending.command.command_id) : undefined))
  /** Apply a receipt only while this actor and account still own the pending input. */
  const acceptReceipt = useCallback(
    (command: TaskInput<'sendTaskCommand'>, receipt: TaskReceipt, active: () => boolean): Promise<boolean> => {
      return confirmChildReceipt(command, receipt, (): boolean => {
        const scopeNow = useLocalView.getState().snapshot
        return active() && scopeNow?.scopeId === scope.scopeId && scopeNow.generation === scope.generation
      }).then((result): boolean => {
        if (!result) return false
        retain({ pending: null })
        if (result.appliedText !== undefined) retain((view) => ({ text: view.text === result.appliedText ? '' : view.text }))
        setNotice(result.notice)
        return true
      })
    },
    [scope.scopeId, scope.generation, retain, setNotice],
  )
  useEffect((): (() => void) => {
    let active = true
    if (!busy && pending && receipt)
      void acceptReceipt(pending, receipt, (): boolean => active).catch((): void => {
        if (active) setNotice('回执确认失败，输入与命令已保留，请重试。')
      })
    return (): void => {
      active = false
    }
  }, [receipt, pending, busy, acceptReceipt])
  const lifetime = useRef(0)
  useEffect(
    (): (() => void) => (): void => {
      lifetime.current++
    },
    [scope.scopeId, scope.generation, resource.id, resource.attempt, resource.taskId, resource.taskVersion],
  )
  const groups = reading.conversation ? conversationTurns(reading.conversation, conversationEntries(reading.conversation, []), reading.conversation.turns![0]!) : []
  /** Return to the retained parent viewport without destroying child text or draft state. */
  const back = (): void => {
    changeResourceLayout(resourceSessionKey(scope), { mode: 'hidden' })
    document.querySelector<HTMLElement>('.task-chat .conversation-scroll')?.focus()
  }
  const readParent = async (): Promise<TaskView['tasks'][number]> => {
    const view = await window.harness!.getTaskView({ scopeId: scope.scopeId, generation: scope.generation, taskId: resource.taskId })
    const row = view.tasks.find((row) => row.task.task_id === resource.taskId)
    if (!row) throw new Error('Parent control metadata unavailable')
    return row
  }
  /** Retry the exact unacknowledged command; only the scheduler can admit a confirmed continuation. */
  const send = async (): Promise<void> => {
    if (sending.current || !child || (!pending && (!continuable || !text.trim()))) return
    const generation = lifetime.current
    sending.current = true
    setBusy(true)
    try {
      const row = await readParent()
      if (lifetime.current !== generation) return
      const command: TaskInput<'sendTaskCommand'> = pending ?? {
        scopeId: scope.scopeId,
        generation: scope.generation,
        command: {
          command_id: crypto.randomUUID(),
          task_id: resource.taskId,
          task_version: resource.taskVersion,
          expected_revision: child.capability.revision,
          expected_state: row.task.phase,
          // This timestamp is created only by the explicit click handler, never while rendering.
          expires_at: Date.now() + 60000,
          action: {
            kind: 'continue_child' as const,
            requestId: crypto.randomUUID(),
            delivery,
            childId: child.id,
            childAttempt: resource.attempt,
            parentAttempt: child.capability.parentAttempt,
            project_version: row.current_project_version,
            text,
          },
        },
      }
      retain({ pending: command })
      const receipt = await window.harness!.sendTaskCommand(command)
      if (!(await acceptReceipt(command, receipt, (): boolean => lifetime.current === generation))) return
      if (lifetime.current !== generation) return
      await refreshWorkbench(scope)
      directory.refresh()
      const children = await window.harness!.getSubagents({ ...scope, taskId: resource.taskId, taskVersion: resource.taskVersion })
      const continued = children.find((row) => row.id === resource.id)
      if (continued && continued.attempt !== resource.attempt) openResource(scope, { ...resource, attempt: continued.attempt })
    } catch {
      if (lifetime.current === generation) setNotice('提交未确认。输入与命令已保留，请重试同一命令。')
    } finally {
      sending.current = false
      if (lifetime.current === generation) setBusy(false)
    }
  }
  const stop = async (): Promise<void> => {
    if (!child || busy) return
    setBusy(true)
    try {
      const row = await readParent()
      const receipt = await window.harness!.sendTaskCommand({
        scopeId: scope.scopeId,
        generation: scope.generation,
        command: {
          command_id: crypto.randomUUID(),
          task_id: resource.taskId,
          task_version: resource.taskVersion,
          expected_revision: child.capability.revision,
          expected_state: row.task.phase,
          expires_at: Date.now() + 60000,
          action: { kind: 'cancel_child', childId: child.id, childAttempt: resource.attempt, parentAttempt: child.capability.parentAttempt },
        },
      })
      setNotice(receipt.result.status === 'applied' ? '已接收停止请求，正在收敛。' : `停止未执行：${receipt.result.reason}`)
      await refreshWorkbench(scope)
      directory.refresh()
    } catch {
      setNotice('停止请求未确认，请刷新状态。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="task-chat subagent-chat" data-subagent-id={resource.id} data-child-attempt={resource.attempt}>
      <nav aria-label="主子对话导航" className="flex flex-wrap items-center gap-2 p-3">
        <Button variant="link" size="sm" onClick={back}>
          返回主对话
        </Button>
        <span aria-hidden="true">/</span>
        <Button variant="ghost" size="sm" onClick={directory.refresh}>
          刷新子代理状态
        </Button>
        <strong className="text-sm">
          {child ? roleLabels[child.role] : '子代理'} · 尝试 {resource.attempt}
        </strong>
        {current && child && ['ready', 'running', 'waiting'].includes(child.phase) ? (
          <Button
            variant="outline"
            size="sm"
            disabled={!connected || busy}
            onClick={(): void => {
              void stop()
            }}
          >
            停止当前子代理
          </Button>
        ) : null}
        {child && child.attempts.length > 1 ? (
          <Select
            value={String(resource.attempt)}
            onValueChange={(value): void => {
              requestAnimationFrame((): void => openResource(scope, { ...resource, attempt: Number(value) }))
            }}
          >
            <SelectTrigger aria-label="选择子代理尝试" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {child.attempts.map((attempt): ReactElement => (
                  <SelectItem key={attempt} value={String(attempt)}>
                    尝试 {attempt}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        ) : null}
      </nav>
      <p className="px-3 text-sm break-words">{child?.title}</p>
      <p role="status" className="conversation-note">
        {current && child?.capability.continuable ? '可续接' : '只读'} · {!current && child ? '这是旧 attempt，仅供阅读。' : (child?.capability.reason ?? (directory.error || '正在核验子代理权限…'))}
      </p>
      {directory.error ? (
        <Button variant="outline" onClick={directory.refresh}>
          重试读取目录
        </Button>
      ) : null}
      <HistoryRequestContext value={input}>
        <HistoryExpansionContext value={reading.expansion}>
          <ConversationHistoryViewport reading={reading} viewportRef={viewportRef}>
            {canRead
              ? groups.map((group): ReactElement => (
                  <ConversationTurn
                    key={group.turn.id}
                    group={group}
                    scope={scope}
                    projectId={scope.projectId}
                    access={access}
                    active={current}
                    streaming={visible && current && !group.turn.inherited && child?.phase === 'running' && connected}
                    sequential={true}
                    forkable={!!reading.conversation && !reading.conversation.unavailable}
                    process={
                      <Collapsible className="execution-activity">
                        <CollapsibleTrigger asChild>
                          <Button variant="ghost" size="sm">
                            执行过程 · {childPhaseLabels[group.turn.phase] ?? group.turn.phase}
                            {group.turn.execution?.requestCount ? ` · ${group.turn.execution.requestCount} 次模型请求` : ''}
                          </Button>
                        </CollapsibleTrigger>
                        <CollapsibleContent>
                          <ToolOutcomes
                            scope={scope}
                            projectId={scope.projectId}
                            conversationId={scope.conversationId}
                            taskId={resource.taskId}
                            taskVersion={resource.taskVersion}
                            child={input.child}
                            revision={revision}
                          />
                        </CollapsibleContent>
                        <ModelRetryStatus
                          execution={group.turn.execution}
                          disabled={busy || !connected}
                          stop={
                            current
                              ? (): void => {
                                  void stop()
                                }
                              : undefined
                          }
                        />
                      </Collapsible>
                    }
                  />
                ))
              : null}
          </ConversationHistoryViewport>
        </HistoryExpansionContext>
      </HistoryRequestContext>
      <div className="conversation-dock p-3">
        {!reading.following && canRead ? (
          <Button variant="outline" size="sm" onClick={reading.latest}>
            回到最新
          </Button>
        ) : null}
        <Field>
          <FieldLabel htmlFor={`child-input-${resource.id}-${resource.attempt}`}>子代理补充输入</FieldLabel>
          <Textarea
            id={`child-input-${resource.id}-${resource.attempt}`}
            value={text}
            maxLength={2000}
            readOnly={!continuable || !!pending}
            onChange={(event): void => retain({ text: event.target.value })}
            placeholder="调度器允许续接时，可在此补充要求"
          />
        </Field>
        <Select value={delivery} onValueChange={(value): void => retain({ delivery: value === 'steer' ? 'steer' : 'queue' })} disabled={!continuable || !!pending}>
          <SelectTrigger aria-label="子代理输入方式">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="queue">排队</SelectItem>
              <SelectItem value="steer">在下一步引导</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
        <Button
          disabled={busy || (!pending && (!continuable || !text.trim()))}
          onClick={(): void => {
            void send()
          }}
        >
          {pending ? '重试同一续接命令' : '发送给子代理'}
        </Button>
        {notice ? (
          <p role="status" className="conversation-note">
            {notice}
          </p>
        ) : null}
      </div>
    </div>
  )
}
