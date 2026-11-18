import { chatText, type ChatDocument, type ChatScope } from '@workspace/shared/sessions'
import { type LocalScopeInput } from '@workspace/shared/shell'
import { type TaskCommand, type TaskReceipt, type TaskViewRow } from '@workspace/shared/tasks'
import { useEffect, useRef, useState } from 'react'
import { useLocalView } from '../../app/local-state.ts'
import { refreshWorkbench, useWorkbench } from '../workbench-state.ts'
import { attachmentSubmitState } from '../conversation/editor/chat-attachment-state.ts'
import { acknowledgeStructuredDraft, currentStructuredDraft, prepareStructuredDraft, restoreStructuredDraft, useStructuredDraftReady } from '../conversation/editor/structured-drafts.ts'
import { useMergeState } from '../../hooks/use-merge-state.ts'
import { createTaskCommand, createTaskSubmission, submissionFeedback } from './task-submission.ts'

interface TaskConversationState {
  busy: boolean
  message: string
  error: boolean
  commandId: string | null
  acknowledgeInput: boolean
}

export interface TaskSubmission extends TaskConversationState {
  draftReady: boolean
  chatScope: ChatScope
  send: (action: TaskCommand['action']) => Promise<boolean>
  restore: (text: string, id?: string) => Promise<void>
}

/** Own revision-bound commands and draft acknowledgement independently of conversation rendering. */
export const useTaskSubmission = (scope: LocalScopeInput, row: TaskViewRow, modelMode: 'fake' | 'real'): TaskSubmission => {
  const task = row.task
  const chatScope = { ...scope, projectId: task.project_id, conversationId: task.conversation?.id ?? task.task_id }
  const draftReady = useStructuredDraftReady(chatScope)
  const [panel, setPanel] = useMergeState((): TaskConversationState => ({ busy: false, message: '', error: false, commandId: null, acknowledgeInput: true }))
  const pending = useWorkbench((state) => (state.details?.taskId === task.task_id ? state.details.pendingSubmissions : undefined))
  const sendLock = useRef(false)
  const [submit] = useState(() =>
    createTaskSubmission(async (input): Promise<TaskReceipt> => {
      const receipt = await window.harness!.sendTaskCommand(input)
      await window.harness!.confirmTaskSubmission({ scopeId: input.scopeId, generation: input.generation, commandId: receipt.command.command_id, rejected: receipt.result.status === 'rejected' })
      return receipt
    }),
  )
  const acknowledged = useRef(new Set<string>())
  /** Explicit recovery also uses the draft store's edit and account guards. */
  const restore = (text: string, id?: string): Promise<void> => restoreStructuredDraft(chatScope, text, id)
  useEffect((): void => {
    const command = pending?.find((item): boolean => item.action.kind === 'submit_turn')
    const document = currentStructuredDraft(chatScope)
    if (draftReady && document && command && !acknowledged.current.has(command.command_id) && command.action.kind === 'submit_turn' && !chatText(document) && !document.attachments.length)
      void restoreStructuredDraft(chatScope, command.action.text, command.action.chatInputId, 'retry')
  }, [pending, draftReady]) // eslint-disable-line react-hooks/exhaustive-deps
  /** Submit against the visible version, keep unsent text on failure, and clear only acknowledged unchanged input. */
  const send = async (action: TaskCommand['action']): Promise<boolean> => {
    if (sendLock.current) return false
    sendLock.current = true
    setPanel({ busy: true, error: false, message: '正在提交请求…' })
    try {
      let sentDocument: ChatDocument | undefined
      let retry: TaskCommand | undefined
      if (action.kind === 'submit_turn') {
        const document = currentStructuredDraft(chatScope)
        if (!draftReady || !document) throw new Error('草稿尚未恢复。')
        retry = pending?.find(
          (command) =>
            action.kind === 'submit_turn' &&
            command.action.kind === 'submit_turn' &&
            command.action.chatInputId === document.submissionId &&
            command.action.text === chatText(document) &&
            command.action.mode === action.mode,
        )
        if (retry) {
          sentDocument = document
          action = retry.action
        } else {
          if (attachmentSubmitState(document, modelMode).pending) throw new Error('附件尚未准备完成。')
          const prepared = await prepareStructuredDraft(chatScope, modelMode)
          const current = await window.harness!.getLocalSnapshot()
          if (current.scopeId !== scope.scopeId || current.generation !== scope.generation) throw new Error('Submission scope changed')
          sentDocument = prepared.document
          action = { ...action, text: prepared.text, chatInputId: prepared.id, project_version: current.revision }
        }
      }
      const receipt = await submit({
        ...scope,
        command:
          retry ??
          createTaskCommand({
            task_id: task.task_id,
            task_version: task.task_version,
            expected_revision: task.revision,
            expected_state: task.phase,
            action,
          }),
      })
      if (useLocalView.getState().snapshot?.scopeId !== scope.scopeId || useLocalView.getState().snapshot?.generation !== scope.generation) return false
      acknowledged.current.add(receipt.command.command_id)
      const { acknowledgeInput, ...feedback } = submissionFeedback(action, receipt)
      if (sentDocument && acknowledgeInput) void acknowledgeStructuredDraft(chatScope, sentDocument)
      setPanel({ ...feedback, commandId: receipt.command.command_id, acknowledgeInput })
      await refreshWorkbench(scope)
      return acknowledgeInput
    } catch (error: unknown) {
      setPanel({ error: true, message: `${error instanceof Error ? error.message : '提交未确认'}。输入已保留，请刷新状态后重试。` })
      return false
    } finally {
      sendLock.current = false
      setPanel({ busy: false })
    }
  }
  return { ...panel, draftReady, chatScope, send, restore }
}
