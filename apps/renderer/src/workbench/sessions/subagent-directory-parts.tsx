/**
 * Module: renderer/workbench/sessions/subagent-directory-parts
 * Responsibility: present the subagent directory section, child facts and continuation/cancel/retry actions.
 * Boundary: open/cancel/retry commands stay behind parent send callback and exact parent-turn guards.
 */
import { resourceKey, type ConversationTurnDisplay, type ResourceScope, type SubagentDirectory as SubagentDirectoryRows } from '@workspace/shared/resources'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { TaskViewRow, TaskCommand } from '@workspace/shared/tasks'
import type { ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Trace, TraceIcon, TraceLine, TraceStatus, TraceTitle, type TraceStatusKind } from '@workspace/ui/components/trace'
import { openResource } from '../resources/resource-state.ts'
import { useSubagentDirectory } from './use-subagent-directory.ts'
import { roleLabels } from './task-label.ts'
import { childPhaseLabels, elapsedLabel } from '../execution/task-presentation.ts'

type SubagentChild = SubagentDirectoryRows[number]

const childTraceStatus = (phase: SubagentChild['phase']): TraceStatusKind => {
  if (phase === 'completed') return 'success'
  if (phase === 'running') return 'running'
  if (phase === 'cancelled') return 'cancelled'
  if (phase === 'requires_review') return 'error'
  return 'pending'
}

const SubagentChildActions = ({
  child,
  workspace,
  turn,
  canMutate,
  disabled,
  send,
}: {
  child: SubagentChild
  workspace: ResourceScope
  turn: ConversationTurnDisplay
  canMutate: boolean
  disabled: boolean
  send: (action: TaskCommand['action']) => Promise<boolean>
}): ReactElement => {
  const resource = { kind: 'subagent' as const, taskId: turn.taskId, taskVersion: turn.taskVersion, id: child.id, attempt: child.attempt }
  return (
    <div className="flex flex-wrap gap-1">
      <Button variant="outline" size="sm" data-child-opener={resourceKey(resource)} onClick={(): void => openResource(workspace, resource)}>
        查看{roleLabels[child.role]}对话
      </Button>
      {canMutate && child.phase !== 'completed' && child.phase !== 'cancelled' ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled}
          onClick={(): void => {
            void send({ kind: 'cancel_child', childId: child.id, childAttempt: child.attempt, parentAttempt: child.capability.parentAttempt })
          }}
        >
          停止{roleLabels[child.role]}子任务
        </Button>
      ) : null}
      {canMutate && !child.mode && (child.phase === 'cancelled' || child.phase === 'requires_review') ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled}
          onClick={(): void => {
            void send({ kind: 'retry_child', childId: child.id, childAttempt: child.attempt, parentAttempt: child.capability.parentAttempt })
          }}
        >
          重试{roleLabels[child.role]}子任务
        </Button>
      ) : null}
    </div>
  )
}

const SubagentDirectoryItem = ({
  child,
  rows,
  workspace,
  row,
  turn,
  disabled,
  send,
}: {
  child: SubagentChild
  rows: SubagentDirectoryRows
  workspace: ResourceScope
  row: TaskViewRow
  turn: ConversationTurnDisplay
  disabled: boolean
  send: (action: TaskCommand['action']) => Promise<boolean>
}): ReactElement => {
  const canMutate = turn.taskId === row.task.task_id && turn.taskVersion === row.task.task_version
  const status = childTraceStatus(child.phase)
  return (
    <TraceLine key={child.id} status={status} data-child-id={child.id}>
      <TraceIcon status={status} />
      <div className="execution-step-body min-w-0 flex-1">
        <div className="execution-step-title">
          <TraceTitle className="font-normal">{roleLabels[child.role]}</TraceTitle>
          <TraceStatus status={status}>{childPhaseLabels[child.phase] ?? child.phase}</TraceStatus>
        </div>
        <p className="text-sm break-words">{child.title}</p>
        <small>
          尝试 {child.attempt} · {child.required ? '必需' : '可选'} · {child.elapsedMs === null ? '耗时未知' : elapsedLabel(child.elapsedMs)}
          {child.usage ? ` · ${child.usage.input} 输入 / ${child.usage.output} 输出 tokens` : ' · 用量未完整记录'}
        </small>
        {child.dependencies.length ? (
          <p className="text-xs">依赖：{child.dependencies.map((id): string => rows.find((other): boolean => other.id === id)?.title ?? id.slice(0, 8)).join('、')}</p>
        ) : null}
        <p className="execution-note">
          {child.capability.continuable ? '可续接' : '只读'} · {child.capability.reason}
        </p>
        <SubagentChildActions child={child} workspace={workspace} turn={turn} canMutate={canMutate} disabled={disabled} send={send} />
      </div>
    </TraceLine>
  )
}

/** Render the subagent directory for one parent turn, hiding empty and error-free sections. */
export const SubagentDirectoryContent = ({
  scope,
  row,
  turn,
  disabled,
  send,
  visible,
}: {
  scope: LocalScopeInput
  row: TaskViewRow
  turn: ConversationTurnDisplay
  disabled: boolean
  send: (action: TaskCommand['action']) => Promise<boolean>
  visible: boolean
}): ReactElement | null => {
  const workspace: ResourceScope = { ...scope, projectId: row.task.project_id, conversationId: row.task.conversation?.id ?? row.task.task_id, taskId: row.task.task_id }
  const directory = useSubagentDirectory({ ...workspace, taskId: turn.taskId, taskVersion: turn.taskVersion }, visible)
  if (!visible || (!directory.rows.length && !directory.error)) return null
  return (
    <section className="subtask-group" aria-label="子代理目录">
      <p className="text-sm font-medium">子代理 · {directory.rows.length}</p>
      {directory.error ? (
        <p role="alert">
          {directory.error}
          <Button variant="link" onClick={directory.refresh}>
            重试读取目录
          </Button>
        </p>
      ) : null}
      <Trace className="execution-steps" aria-label="子任务进度">
        {directory.rows.map((child): ReactElement => (
          <SubagentDirectoryItem key={child.id} child={child} rows={directory.rows} workspace={workspace} row={row} turn={turn} disabled={disabled} send={send} />
        ))}
      </Trace>
    </section>
  )
}
