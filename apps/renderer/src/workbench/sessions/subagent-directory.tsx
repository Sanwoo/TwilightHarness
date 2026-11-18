import type { TaskViewRow, ConversationTurnDisplay, LocalScopeInput, TaskCommand } from '@workspace/shared'
import type { ReactElement } from 'react'

import { Button } from '@workspace/ui/components/button'
import { Badge } from '@workspace/ui/components/badge'
import { resourceKey } from '@workspace/shared/resources'
import { transitionConversation } from '../resources/conversation-navigation.ts'
import { openResource } from '../resources/resource-state.ts'
import { useSubagentDirectory } from './use-subagent-directory.ts'
import { roleLabels } from './task-label.ts'
import { childPhaseLabels, elapsedLabel } from '../execution/task-presentation.ts'

/** Open an actual child attempt in the existing resource tabs, leaving the parent's reading seat mounted. */
export const SubagentDirectory = ({
  scope,
  row,
  turn,
  disabled,
  send,
}: {
  scope: LocalScopeInput
  row: TaskViewRow
  turn: ConversationTurnDisplay
  disabled: boolean
  send: (action: TaskCommand['action']) => Promise<boolean>
}): ReactElement | null => {
  const workspace = { ...scope, projectId: row.task.project_id, conversationId: row.task.conversation?.id ?? row.task.task_id, taskId: row.task.task_id }
  const directory = useSubagentDirectory({ ...workspace, taskId: turn.taskId, taskVersion: turn.taskVersion })
  if (!directory.rows.length && !directory.error) return null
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
      <ul className="execution-steps" aria-label="子任务进度">
        {directory.rows.map((child): ReactElement => (
          <li key={child.id}>
            <div className="execution-step-body min-w-0">
              <div className="execution-step-title">
                <span>{roleLabels[child.role]}</span>
                <Badge variant="secondary">{childPhaseLabels[child.phase] ?? child.phase}</Badge>
              </div>
              <p className="text-sm break-words">{child.title}</p>
              <small>
                尝试 {child.attempt} · {child.required ? '必需' : '可选'} · {child.elapsedMs === null ? '耗时未知' : elapsedLabel(child.elapsedMs)}
                {child.usage ? ` · ${child.usage.input} 输入 / ${child.usage.output} 输出 tokens${child.usageKind === 'fake-placeholder' ? '（模拟）' : ''}` : ' · 用量未完整记录'}
              </small>
              {child.dependencies.length ? (
                <p className="text-xs">依赖：{child.dependencies.map((id): string => directory.rows.find((other): boolean => other.id === id)?.title ?? id.slice(0, 8)).join('、')}</p>
              ) : null}
              <p className="execution-note">
                {child.capability.continuable ? '可续接' : '只读'} · {child.capability.reason}
              </p>
              <div className="flex flex-wrap gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  data-child-opener={resourceKey({ kind: 'subagent', taskId: turn.taskId, taskVersion: turn.taskVersion, id: child.id, attempt: child.attempt })}
                  onClick={() => transitionConversation(() => openResource(workspace, { kind: 'subagent', taskId: turn.taskId, taskVersion: turn.taskVersion, id: child.id, attempt: child.attempt }))}
                >
                  查看{roleLabels[child.role]}对话
                </Button>
                {turn.taskId === row.task.task_id && turn.taskVersion === row.task.task_version && !['completed', 'cancelled'].includes(child.phase) ? (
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
                {!child.mode && turn.taskId === row.task.task_id && turn.taskVersion === row.task.task_version && ['cancelled', 'requires_review'].includes(child.phase) ? (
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
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
