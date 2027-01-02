import { chatText, type ChatScope } from '@workspace/shared/sessions'
import { type LocalScopeInput } from '@workspace/shared/shell'
import { type TaskCommand, type TaskReceipt, type TaskViewRow } from '@workspace/shared/tasks'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useWorkbench } from '../workbench-state.ts'
import { currentStructuredDraft, restoreStructuredDraft, useStructuredDraftReady } from '../conversation/editor/structured-drafts.ts'
import { useMergeState } from '../../hooks/use-merge-state.ts'
import { createTaskSubmission } from './task-submission.ts'
import { sendTaskAction, type TaskSubmissionRuntime, type TaskSubmissionState } from './task-submission-operations.ts'
import { desktopClient } from '../../app/clients/sessions.ts'

/** Public submission state and actions returned by the task chat hook. */
export interface TaskSubmission extends TaskSubmissionState {
  draftReady: boolean
  chatScope: ChatScope
  send: (action: TaskCommand['action']) => Promise<boolean>
  restore: (text: string, id?: string) => Promise<void>
}

/** Own revision-bound commands and draft acknowledgement independently of conversation rendering. */
export const useTaskSubmission = (scope: LocalScopeInput, row: TaskViewRow): TaskSubmission => {
  const task = row.task
  const chatScope = { ...scope, projectId: task.project_id, conversationId: task.conversation?.id ?? task.task_id }
  const draftReady = useStructuredDraftReady(chatScope)
  const [panel, setPanel] = useMergeState((): TaskSubmissionState => ({ busy: false, message: '', error: false, commandId: null, acknowledgeInput: true }))
  const pending = useWorkbench((state) => (state.details?.taskId === task.task_id ? state.details.pendingSubmissions : undefined))
  const sendLock = useRef(false)
  const [submit] = useState(() =>
    createTaskSubmission(async (input): Promise<TaskReceipt> => {
      const receipt = await desktopClient.sendTaskCommand(input)
      await desktopClient.confirmTaskSubmission({ scopeId: input.scopeId, generation: input.generation, commandId: receipt.command.command_id, rejected: receipt.result.status === 'rejected' })
      return receipt
    }),
  )
  const acknowledged = useRef(new Set<string>())
  /** Explicit recovery also uses the draft store's edit and account guards. */
  const restore = (text: string, id?: string): Promise<void> => restoreStructuredDraft(chatScope, text, id)
  const restorePending = useEffectEvent((): void => {
    const command = pending?.find((item): boolean => item.action.kind === 'submit_turn')
    const document = currentStructuredDraft(chatScope)
    if (draftReady && document && command && !acknowledged.current.has(command.command_id) && command.action.kind === 'submit_turn' && !chatText(document) && !document.attachments.length)
      void restoreStructuredDraft(chatScope, command.action.text, command.action.chatInputId, 'retry')
  })
  useEffect((): void => {
    restorePending()
  }, [pending, draftReady])
  useEffect((): void => {
    if (panel.error && panel.message) toast.error(panel.message, { id: `task-submission-error:${task.task_id}` })
  }, [panel.error, panel.message, task.task_id])
  const runtime: TaskSubmissionRuntime = { scope, task, chatScope, draftReady, pending, sendLock, submit, acknowledged, setPanel }
  const send = (action: TaskCommand['action']): Promise<boolean> => sendTaskAction(runtime, action)
  return { ...panel, draftReady, chatScope, send, restore }
}
