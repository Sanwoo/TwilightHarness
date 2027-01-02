/** Submission preparation, acknowledgement and runtime helpers for task chat input. */
import { chatText, type ChatDocument, type ChatScope, type CreateWorktree } from '@workspace/shared/sessions'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { TaskCommand, TaskInput, TaskReceipt, TaskViewRow } from '@workspace/shared/tasks'
import { useLocalView } from '../../app/local-state.ts'
import { refreshWorkbench, selectWorkbench, workbenchNavigation } from '../workbench-state.ts'
import { attachmentSubmitState, hasPendingNativeSelection } from '../conversation/editor/chat-attachment-state.ts'
import { acknowledgeStructuredDraft, currentStructuredDraft, prepareStructuredDraft } from '../conversation/editor/structured-drafts.ts'
import { createTaskCommand, submissionFeedback } from './task-submission.ts'
import { desktopClient } from '../../app/clients/sessions.ts'
import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { hasUsableModel, unavailableModelReason } from '../../settings/model-readiness.ts'
import type { Draft } from '../../app/session-draft.ts'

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

interface CreateNewTaskDraft {
  prepare: () => Promise<{ id: string; text: string; document: ChatDocument }>
  acknowledge: (document: ChatDocument) => Promise<void>
}

export interface CreateNewTaskInput {
  scope: LocalScopeInput
  projectId: string
  sessionId: string
  draft: CreateNewTaskDraft
  harnessTask: boolean
  worktree: CreateWorktree | undefined
  worktreeReady: boolean
  workspace: Draft<{ worktree: CreateWorktree | undefined }>
  setPanel: (update: { message: string }) => void
  onCreated: () => void
}

/** Create from the prepared draft and clear only the input acknowledged by this profile. */
export const createNewTask = async ({ scope, projectId, sessionId, draft, harnessTask, worktree, worktreeReady, workspace, setPanel, onCreated }: CreateNewTaskInput): Promise<void> => {
  const navigation = workbenchNavigation()
  const models = useLocalView.getState().snapshot?.models
  if (!harnessTask && !hasUsableModel(models)) {
    setPanel({ message: unavailableModelReason(models) })
    return
  }
  if (hasPendingNativeSelection({ ...scope, projectId, conversationId: sessionId })) {
    setPanel({ message: '附件选择尚未完成，请等待选择结果后再创建任务。' })
    return
  }
  if (worktree && (!worktreeReady || !worktree.repository.trim() || !worktree.from.trim())) {
    setPanel({ message: '请先完成项目 Git 信息读取并确认可用后再创建 Worktree 会话。' })
    return
  }
  const prepared = await draft.prepare()
  const testHarness = harnessTask ? desktopClient.testHarness : undefined
  if (harnessTask && !testHarness) throw new Error('测试 Harness 不可用，无法创建演示任务。')
  const input = {
    ...scope,
    projectId,
    confirmLocalInputs: true as const,
    agent: { prompt: prepared.text, chatInputId: prepared.id },
    sessionId,
    ...(worktree ? { worktree } : {}),
  }
  const result = testHarness ? await testHarness.createFakeTask(input) : await desktopClient.createLocalTask(input)
  if (useLocalView.getState().snapshot?.scopeId !== scope.scopeId || useLocalView.getState().snapshot?.generation !== scope.generation) return
  workspace.reset(workspace.value)
  void draft.acknowledge(prepared.document)
  if (useLocalView.getState().snapshot?.scopeId !== scope.scopeId || useLocalView.getState().snapshot?.generation !== scope.generation) return
  if (navigation === workbenchNavigation()) {
    selectWorkbench(result.projectId, result.taskId)
    onCreated()
  }
  await refreshWorkbench(scope)
}

const prepareSubmission = async (runtime: TaskSubmissionRuntime, action: TaskCommand['action']): Promise<PreparedSubmission> => {
  if (action.kind !== 'submit_turn') return { action }
  const document = currentStructuredDraft(runtime.chatScope)
  if (!runtime.draftReady || !document) throw new Error('草稿尚未恢复。')
  if (hasPendingNativeSelection(runtime.chatScope)) throw new Error('附件尚未准备完成。')
  const retry = runtime.pending?.find((command) => command.action.kind === 'submit_turn' && command.action.chatInputId === document.submissionId && command.action.text === chatText(document))
  if (retry) return { action: retry.action, retry, sentDocument: document }
  if (attachmentSubmitState(document).pending) throw new Error('附件尚未准备完成。')
  const prepared = await prepareStructuredDraft(runtime.chatScope)
  const current = await desktopClient.getLocalSnapshot()
  if (current.scopeId !== runtime.scope.scopeId || current.generation !== runtime.scope.generation) throw new Error('提交所属的工作区已变化，请刷新后重试。')
  return { action: { ...action, text: prepared.text, chatInputId: prepared.id, project_version: current.revision }, sentDocument: prepared.document }
}

const finalizeSubmission = async (runtime: TaskSubmissionRuntime, prepared: PreparedSubmission, receipt: TaskReceipt): Promise<boolean> => {
  const snapshot = useLocalView.getState().snapshot
  if (snapshot?.scopeId !== runtime.scope.scopeId || snapshot?.generation !== runtime.scope.generation) return false
  runtime.acknowledged.current.add(receipt.command.command_id)
  const feedback = submissionFeedback(prepared.action, receipt)
  if (prepared.sentDocument && feedback.acknowledgeInput) void acknowledgeStructuredDraft(runtime.chatScope, prepared.sentDocument)
  runtime.setPanel({ ...feedback, commandId: receipt.command.command_id })
  await refreshWorkbench(runtime.scope)
  return feedback.acknowledgeInput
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
    const reason = ipcErrorMessage(error, '请求未提交').replace(/[。！？.!?]+$/u, '')
    runtime.setPanel({ error: true, message: `${reason}。输入已保留。` })
    return false
  } finally {
    runtime.sendLock.current = false
    runtime.setPanel({ busy: false })
  }
}
