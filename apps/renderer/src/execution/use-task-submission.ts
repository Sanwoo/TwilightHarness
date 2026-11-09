import { useEffect, useRef, useState } from 'react'
import { chatText, type LocalScopeInput, type TaskCommand, type TaskView, type TaskReceipt, type ChatDocument, type ChatScope } from '@workspace/contracts'
import { useStructuredDraft, restoreStructuredDraft } from '../conversation/editor/structured-drafts.ts'
import { attachmentsPending } from '../conversation/editor/chat-attachment-state.ts'
import { usePanelState } from '../app/use-panel-state.ts'
import { useWorkbench, refreshWorkbench } from '../app/workbench-state.ts'
import { useLocalView } from '../app/local-state.ts'
import { createTaskSubmission, submissionFeedback } from './task-submission.ts'

interface TaskConversationState {
  busy: boolean
  message: string
  error: boolean
  commandId: string | null
  acknowledgeInput: boolean
}

export interface TaskSubmission extends TaskConversationState {
  draft: ReturnType<typeof useStructuredDraft>
  chatScope: ChatScope
  send: (action: TaskCommand['action']) => Promise<void>
  restore: (text: string, id?: string) => Promise<void>
}

/** Own revision-bound commands and draft acknowledgement independently of conversation rendering. */
export const useTaskSubmission = (scope: LocalScopeInput, row: TaskView['tasks'][number], modelMode: 'fake' | 'real'): TaskSubmission => {
  const task = row.task
  const chatScope = { ...scope, projectId: task.project_id, conversationId: task.conversation?.id ?? task.task_id }
  const draft = useStructuredDraft(chatScope)
  const [panel, setPanel] = usePanelState((): TaskConversationState => ({ busy: false, message: '', error: false, commandId: null, acknowledgeInput: true }))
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
    if (draft.ready && command && !acknowledged.current.has(command.command_id) && command.action.kind === 'submit_turn' && !chatText(draft.document) && !draft.document.attachments.length)
      void restoreStructuredDraft(chatScope, command.action.text, command.action.chatInputId, 'retry')
  }, [pending, draft.ready]) // eslint-disable-line react-hooks/exhaustive-deps
  /** Submit against the visible version, keep unsent text on failure, and clear only acknowledged unchanged input. */
  const send = async (action: TaskCommand['action']): Promise<void> => {
    if (sendLock.current) return
    sendLock.current = true
    setPanel({ busy: true, error: false, message: '正在提交请求…' })
    try {
      let sentDocument: ChatDocument | undefined
      const retry = pending?.find(
        (command) =>
          action.kind === 'submit_turn' &&
          command.action.kind === 'submit_turn' &&
          command.action.chatInputId === draft.document.submissionId &&
          command.action.text === chatText(draft.document) &&
          command.action.mode === action.mode,
      )
      if (retry) {
        sentDocument = draft.document
        action = retry.action
      } else if (action.kind === 'submit_turn') {
        if (attachmentsPending(draft.document, modelMode)) throw new Error('附件尚未准备完成。')
        const prepared = await draft.prepare(modelMode)
        const current = await window.harness!.getLocalSnapshot()
        if (current.scopeId !== scope.scopeId || current.generation !== scope.generation) throw new Error('Submission scope changed')
        sentDocument = prepared.document
        action = { ...action, text: prepared.text, chatInputId: prepared.id, project_version: current.revision }
      }
      const receipt = await submit({
        ...scope,
        command: retry ?? {
          command_id: crypto.randomUUID(),
          task_id: task.task_id,
          task_version: task.task_version,
          expected_revision: task.revision,
          expected_state: task.phase,
          expires_at: Date.now() + 60000,
          action,
        },
      })
      if (useLocalView.getState().snapshot?.scopeId !== scope.scopeId || useLocalView.getState().snapshot?.generation !== scope.generation) return
      acknowledged.current.add(receipt.command.command_id)
      const { acknowledgeInput, ...feedback } = submissionFeedback(action, receipt)
      if (sentDocument && acknowledgeInput) await draft.acknowledge(sentDocument)
      setPanel({ ...feedback, commandId: receipt.command.command_id, acknowledgeInput })
      await refreshWorkbench(scope)
    } catch (error: unknown) {
      setPanel({ error: true, message: `${error instanceof Error ? error.message : '提交未确认'}。输入已保留，请刷新状态后重试。` })
    } finally {
      sendLock.current = false
      setPanel({ busy: false })
    }
  }
  return { ...panel, draft, chatScope, send, restore }
}
