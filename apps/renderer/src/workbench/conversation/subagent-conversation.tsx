import type { Resource, ResourceScope } from '@workspace/shared/resources'
import { useMemo, type ReactElement } from 'react'
import { useChildContinuation } from '../execution/child-continuation.ts'

import { Button } from '@workspace/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@workspace/ui/components/collapsible'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Textarea } from '@workspace/ui/components/textarea'
import { useWorkbench } from '../workbench-state.ts'
import { ToolOutcomes } from '../execution/execution-activity.tsx'
import { ModelRetryStatus } from '../execution/model-retry-status.tsx'
import { childPhaseLabels, conversationEntries, conversationTurns } from '../execution/task-presentation.ts'
import { openResource, resourceViewKey, saveResourceView, useResourceState } from '../resources/resource-state.ts'
import { roleLabels } from '../sessions/task-label.ts'
import { HistoryExpansionContext, HistoryRequestContext } from './conversation-history-context.ts'
import { ConversationHistoryViewport } from './conversation-history-viewport.tsx'
import { ConversationTurn } from './conversation-turn.tsx'
import { useConversationHistory } from './use-conversation-history.ts'

/** Host an addressed actor using the same history, messages, process and stream readers as the parent. */
export const SubagentConversation = ({ scope, resource, visible = true }: { scope: ResourceScope; resource: Extract<Resource, { kind: 'subagent' }>; visible?: boolean }): ReactElement => {
  const input = { ...scope, taskId: resource.taskId, taskVersion: resource.taskVersion, child: { id: resource.id, attempt: resource.attempt } }
  const { child, current, directoryError, text, delivery, pending, editable, canSend, canStop, notice, editText, editDelivery, send, stop, refresh } = useChildContinuation(scope, resource, visible)
  const connected = useWorkbench((state) => state.snapshot?.connected ?? false)
  const access = useWorkbench((state) => state.snapshot?.projectAccess[scope.projectId] ?? '')
  const revision = useWorkbench((state) => state.snapshot?.localTasks.find((row): boolean => row.taskId === resource.taskId)?.revision)
  const viewKey = resourceViewKey(scope, resource)
  const retention = useMemo(
    () => ({ load: () => useResourceState.getState().views[viewKey]?.anchor ?? null, save: (anchor: import('@workspace/shared').ReadingAnchor) => saveResourceView(viewKey, { anchor }) }),
    [viewKey],
  )
  const canRead = !!child?.capability.history
  const { viewport: viewportRef, ...reading } = useConversationHistory({ input, access, enabled: canRead, revision, retention, visible })
  const groups = reading.conversation ? conversationTurns(reading.conversation, conversationEntries(reading.conversation, []), reading.conversation.turns![0]!) : []
  return (
    <div className="task-chat subagent-chat" data-subagent-id={resource.id} data-child-attempt={resource.attempt}>
      <nav aria-label="主子对话导航" className="flex shrink-0 flex-wrap items-center gap-2 px-4 py-3">
        <Button variant="ghost" size="sm" onClick={refresh}>
          刷新子代理状态
        </Button>
        <span className="text-sm font-medium">
          {child ? roleLabels[child.role] : '子代理'} · 尝试 {resource.attempt}
        </span>
        {current && child && ['ready', 'running', 'waiting'].includes(child.phase) ? (
          <Button
            variant="outline"
            size="sm"
            disabled={!canStop}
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
      <p className="px-4 text-sm break-words">{child?.title}</p>
      <p role="status" className="conversation-note">
        {current && child?.capability.continuable ? '可续接' : '只读'} · {!current && child ? '这是旧 attempt，仅供阅读。' : (child?.capability.reason ?? (directoryError || '正在核验子代理权限…'))}
      </p>
      {directoryError ? (
        <Button variant="outline" onClick={refresh}>
          重试读取目录
        </Button>
      ) : null}
      <HistoryRequestContext value={input}>
        <HistoryExpansionContext value={reading.expansion}>
          <ConversationHistoryViewport groups={groups} reading={reading} viewportRef={viewportRef}>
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
                          disabled={!canStop}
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
        <div className="conversation-dock-content">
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
              readOnly={!editable}
              onChange={(event): void => editText(event.target.value)}
              placeholder="调度器允许续接时，可在此补充要求"
            />
          </Field>
          <Select value={delivery} onValueChange={(value): void => editDelivery(value === 'steer' ? 'steer' : 'queue')} disabled={!editable}>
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
            disabled={!canSend}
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
    </div>
  )
}
