/**
 * Module: renderer/workbench/conversation/subagent-conversation-parts
 * Responsibility: present subagent header, status, turn process, history turns and continuation dock.
 * Boundary: callbacks own state and command authority; these components only render facts.
 */
import type { ConversationHistoryRequest, ConversationTurnDisplay, Resource, ResourceScope } from '@workspace/shared/resources'
import type { ReactElement } from 'react'
import { type ChildContinuation } from '../execution/child-continuation.ts'
import { Button } from '@workspace/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@workspace/ui/components/collapsible'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Textarea } from '@workspace/ui/components/textarea'
import { ToolOutcomes } from '../execution/execution-activity.tsx'
import { ModelRetryStatus } from '../execution/model-retry-status.tsx'
import { childPhaseLabels, type ConversationDisplayTurn } from '../execution/task-presentation.ts'
import { openResource } from '../resources/resource-state.ts'
import { roleLabels } from '../sessions/task-label.ts'
import { ConversationTurn } from './conversation-turn.tsx'

/** Addressed subagent resource identity. */
export type SubagentResource = Extract<Resource, { kind: 'subagent' }>

/** Select one recorded subagent attempt without leaving the parent conversation. */
export const SubagentAttemptSelect = ({ scope, resource, attempts }: { scope: ResourceScope; resource: SubagentResource; attempts: number[] }): ReactElement => (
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
        {attempts.map((attempt): ReactElement => (
          <SelectItem key={attempt} value={String(attempt)}>
            尝试 {attempt}
          </SelectItem>
        ))}
      </SelectGroup>
    </SelectContent>
  </Select>
)

/** Render refresh, role identity, stop control and attempt selection. */
export const SubagentHeader = ({
  resource,
  scope,
  child,
  current,
  canStop,
  refresh,
  stop,
}: {
  resource: SubagentResource
  scope: ResourceScope
  child: ChildContinuation['child']
  current: boolean
  canStop: boolean
  refresh: () => void
  stop: () => Promise<void>
}): ReactElement => (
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
    {child && child.attempts.length > 1 ? <SubagentAttemptSelect scope={scope} resource={resource} attempts={child.attempts} /> : null}
  </nav>
)

/** Render one turn execution activity panel with authorized outcomes and retry status. */
export const SubagentTurnProcess = ({
  scope,
  resource,
  input,
  turn,
  canStop,
  current,
  revision,
  stop,
}: {
  scope: ResourceScope
  resource: SubagentResource
  input: ConversationHistoryRequest
  turn: ConversationTurnDisplay
  canStop: boolean
  current: boolean
  revision: number | undefined
  stop: () => Promise<void>
}): ReactElement => (
  <Collapsible className="execution-activity">
    <CollapsibleTrigger asChild>
      <Button variant="ghost" size="sm">
        执行过程 · {childPhaseLabels[turn.phase] ?? turn.phase}
        {turn.execution?.requestCount ? ` · ${turn.execution.requestCount} 次模型请求` : ''}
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
      execution={turn.execution}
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
)

/** Render the addressed subagent turn stream inside the shared history viewport. */
export const SubagentTurns = ({
  scope,
  resource,
  input,
  groups,
  access,
  current,
  visible,
  child,
  connected,
  forkable,
  revision,
  canStop,
  stop,
}: {
  scope: ResourceScope
  resource: SubagentResource
  input: ConversationHistoryRequest
  groups: ConversationDisplayTurn[]
  access: string
  current: boolean
  visible: boolean
  child: ChildContinuation['child']
  connected: boolean
  forkable: boolean
  revision: number | undefined
  canStop: boolean
  stop: () => Promise<void>
}): ReactElement => (
  <>
    {groups.map((group): ReactElement => (
      <ConversationTurn
        key={group.turn.id}
        group={group}
        scope={scope}
        projectId={scope.projectId}
        access={access}
        active={current}
        streaming={visible && current && !group.turn.inherited && child?.phase === 'running' && connected}
        sequential={true}
        forkable={forkable}
        process={<SubagentTurnProcess scope={scope} resource={resource} input={input} turn={group.turn} canStop={canStop} current={current} revision={revision} stop={stop} />}
      />
    ))}
  </>
)

/** Render the continuation input, delivery selector, send button and latest-position control. */
export const SubagentDock = (props: {
  resource: SubagentResource
  text: string
  delivery: 'queue' | 'steer'
  pending: boolean
  editable: boolean
  canSend: boolean
  notice: string
  following: boolean
  canRead: boolean
  onLatest: () => void
  onText: (text: string) => void
  onDelivery: (delivery: 'queue' | 'steer') => void
  onSend: () => void
}): ReactElement => (
  <div className="conversation-dock p-3">
    <div className="conversation-dock-content">
      {!props.following && props.canRead ? (
        <Button variant="outline" size="sm" onClick={props.onLatest}>
          回到最新
        </Button>
      ) : null}
      <Field>
        <FieldLabel htmlFor={`child-input-${props.resource.id}-${props.resource.attempt}`}>子代理补充输入</FieldLabel>
        <Textarea
          id={`child-input-${props.resource.id}-${props.resource.attempt}`}
          value={props.text}
          maxLength={2000}
          readOnly={!props.editable}
          onChange={(event): void => props.onText(event.target.value)}
          placeholder="调度器允许续接时，可在此补充要求"
        />
      </Field>
      <Select value={props.delivery} onValueChange={(value): void => props.onDelivery(value === 'steer' ? 'steer' : 'queue')} disabled={!props.editable}>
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
      <Button disabled={!props.canSend} onClick={props.onSend}>
        {props.pending ? '重试同一续接命令' : '发送给子代理'}
      </Button>
      {props.notice ? (
        <p role="status" className="conversation-note">
          {props.notice}
        </p>
      ) : null}
    </div>
  </div>
)

/** Render the child title, permission/availability note and directory retry action. */
export const SubagentStatusLine = ({ child, current, directoryError, refresh }: { child: ChildContinuation['child']; current: boolean; directoryError: string; refresh: () => void }): ReactElement => (
  <>
    <p className="px-4 text-sm break-words">{child?.title}</p>
    <p role="status" className="conversation-note">
      {current && child?.capability.continuable ? '可续接' : '只读'} · {!current && child ? '这是旧 attempt，仅供阅读。' : (child?.capability.reason ?? (directoryError || '正在核验子代理权限…'))}
    </p>
    {directoryError ? (
      <Button variant="outline" onClick={refresh}>
        重试读取目录
      </Button>
    ) : null}
  </>
)
