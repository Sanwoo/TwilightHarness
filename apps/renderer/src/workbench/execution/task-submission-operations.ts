/** Submission preparation, acknowledgement and runtime helpers for task chat input. */
import { chatText, type ChatDocument, type ChatScope } from '@workspace/shared/sessions'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { TaskCommand, TaskInput, TaskReceipt, TaskViewRow } from '@workspace/shared/tasks'
import { useLocalView } from '../../app/local-state.ts'
import { refreshWorkbench } from '../workbench-state.ts'
import { attachmentSubmitState } from '../conversation/editor/chat-attachment-state.ts'
import { acknowledgeStructuredDraft, currentStructuredDraft, prepareStructuredDraft } from '../conversation/editor/structured-drafts.ts'
import { createTaskCommand, submissionFeedback } from './task-submission.ts'
import { desktopClient } from '../../app/clients/sessions.ts'

/** Panel-local feedback state for one task chat submission surface. */
export interface TaskSubmissionState {
  busy: boolean
  message: string
  error: boolean
  commandId: string | null
  acknowledgeInput: boolean
}

/** Current-render dependencies required to prepare, send and acknowledge one task command. */
export interface TaskSubmissionRuntime {
  scope: LocalScopeInput
  task: TaskViewRow['task']
  modelMode: 'fake' | 'real'
  chatScope: ChatScope
  draftReady: boolean
  pending: TaskCommand[] | undefined
  sendLock: { current: boolean }
  submit: (input: TaskInput<'sendTaskCommand'>) => Promise<TaskReceipt>
  acknowledged: { current: Set<string> }
  setPanel: (update: Partial<TaskSubmissionState> | ((state: TaskSubmissionState) => Partial<TaskSubmissionState>)) => void
}

interface PreparedSubmission {
  action: TaskCommand['action']
  retry?: TaskCommand
  sentDocument?: ChatDocument
}

const prepareSubmission = async (runtime: TaskSubmissionRuntime, action: TaskCommand['action']): Promise<PreparedSubmission> => {
  if (action.kind !== 'submit_turn') return { action }
  const document = currentStructuredDraft(runtime.chatScope)
  if (!runtime.draftReady || !document) throw new Error('草稿尚未恢复。')
  const retry = runtime.pending?.find(
    (command) =>
      action.kind === 'submit_turn' &&
      command.action.kind === 'submit_turn' &&
      command.action.chatInputId === document.submissionId &&
      command.action.text === chatText(document) &&
      command.action.mode === action.mode,
  )
  if (retry) return { action: retry.action, retry, sentDocument: document }
  if (attachmentSubmitState(document, runtime.modelMode).pending) throw new Error('附件尚未准备完成。')
  const prepared = await prepareStructuredDraft(runtime.chatScope, runtime.modelMode)
  const current = await desktopClient.getLocalSnapshot()
  if (current.scopeId !== runtime.scope.scopeId || current.generation !== runtime.scope.generation) throw new Error('Submission scope changed')
  return { action: { ...action, text: prepared.text, chatInputId: prepared.id, project_version: current.revision }, sentDocument: prepared.document }
}

const finalizeSubmission = async (runtime: TaskSubmissionRuntime, prepared: PreparedSubmission, receipt: TaskReceipt): Promise<boolean> => {
  if (useLocalView.getState().snapshot?.scopeId !== runtime.scope.scopeId || useLocalView.getState().snapshot?.generation !== runtime.scope.generation) return false
  runtime.acknowledged.current.add(receipt.command.command_id)
  const { acknowledgeInput, ...feedback } = submissionFeedback(prepared.action, receipt)
  if (prepared.sentDocument && acknowledgeInput) void acknowledgeStructuredDraft(runtime.chatScope, prepared.sentDocument)
  runtime.setPanel({ ...feedback, commandId: receipt.command.command_id, acknowledgeInput })
  await refreshWorkbench(runtime.scope)
  return acknowledgeInput
}

/** Submit one action against the visible task version, keeping unsent text on failure and clearing only acknowledged input. */
export const sendTaskAction = async (runtime: TaskSubmissionRuntime, action: TaskCommand['action']): Promise<boolean> => {
  if (runtime.sendLock.current) return false
  runtime.sendLock.current = true
  runtime.setPanel({ busy: true, error: false, message: '正在提交请求…' })
  try {
    const prepared = await prepareSubmission(runtime, action)
    const receipt = await runtime.submit({
      ...runtime.scope,
      command:
        prepared.retry ??
        createTaskCommand({
          task_id: runtime.task.task_id,
          task_version: runtime.task.task_version,
          expected_revision: runtime.task.revision,
          expected_state: runtime.task.phase,
          action: prepared.action,
        }),
    })
    return await finalizeSubmission(runtime, prepared, receipt)
  } catch (error: unknown) {
    runtime.setPanel({ error: true, message: `${error instanceof Error ? error.message : '提交未确认'}。输入已保留，请刷新状态后重试。` })
    return false
  } finally {
    runtime.sendLock.current = false
    runtime.setPanel({ busy: false })
  }
}
