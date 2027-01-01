/** State, derived conversation model and action bindings for the task conversation view. */

import { useShallow } from 'zustand/react/shallow'
import { createContext, useRef, useState } from 'react'
import { chatText } from '@workspace/shared/sessions'
import type { ConversationHistoryRequest } from '@workspace/shared/resources'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { TaskViewRow } from '@workspace/shared/tasks'
import { isTestHarness } from '../../app/clients/desktop-bridge.ts'
import { useWorkbench } from '../workbench-state.ts'
import { conversationEntries, conversationTurns } from '../execution/task-presentation.ts'
import { currentStructuredDraft } from './editor/structured-drafts.ts'
import { useTaskSubmission } from '../execution/use-task-submission.ts'
import { taskDisplayState } from '../sessions/task-label.ts'
import { useConversationHistory } from './use-conversation-history.ts'

/** Read workbench scope, session details and authorized history for one task conversation. */
const useTaskConversationReading = ({ scope, row, visible }: { scope: LocalScopeInput; row: TaskViewRow; visible: boolean }) => {
  const task = row.task
  const connected = useWorkbench((state) => state.snapshot?.connected ?? false)
  const access = useWorkbench((state) => state.snapshot?.projectAccess[task.project_id] ?? '')
  const session = useWorkbench((state) => state.snapshot?.sessions.entries.find((entry) => entry.id === task.conversation?.id))
  const details = useWorkbench((state) => (state.details?.taskId === row.task.task_id ? state.details : null))
  const historyInput: ConversationHistoryRequest = {
    scopeId: scope.scopeId,
    generation: scope.generation,
    projectId: row.task.project_id,
    taskId: row.task.task_id,
    taskVersion: row.task.task_version,
    conversationId: row.task.conversation?.id ?? row.task.task_id,
  }
  const { viewport: viewportRef, ...reading } = useConversationHistory({ input: historyInput, access, details: details?.conversation, enabled: true, visible })
  const conversation = reading.conversation
  const outline = conversation?.turns ?? details?.conversation?.turns
  const navigationTargetRef = useRef<string | null>(null)
  const branchSource = session?.source
  const pi = details?.pi.find((item): boolean => item.taskId === task.task_id)
  const modelMode = pi?.mode ?? task.mode ?? session?.source?.mode ?? 'real'
  const legacyFakeReadOnly = modelMode === 'fake' && !isTestHarness()
  return { task, connected, access, session, details, historyInput, viewportRef, reading, conversation, outline, navigationTargetRef, branchSource, pi, modelMode, legacyFakeReadOnly }
}

/** Own the task submission binding and deferred draft restoration confirmation. */
const useTaskConversationSubmission = ({ scope, row }: { scope: LocalScopeInput; row: TaskViewRow }) => {
  const submission = useTaskSubmission(scope, row)
  const { busy, message, error, commandId, acknowledgeInput, send } = submission
  const [replacement, setReplacement] = useState<(() => void) | null>(null)
  const restore = (text: string, id?: string): void => {
    const original = currentStructuredDraft(submission.chatScope)
    if (!submission.draftReady || !original) return
    if (!original.attachments.length && !chatText(original)) {
      void submission.restore(text, id)
      return
    }
    setReplacement(() => () => {
      if (currentStructuredDraft(submission.chatScope) === original) void submission.restore(text, id)
      setReplacement(null)
    })
  }
  return { submission, busy, message, error, commandId, acknowledgeInput, send, replacement, setReplacement, restore }
}

/** Select command receipts for the task and every task in its conversation tree. */
const useTaskConversationReceipts = (task: TaskViewRow['task']) => {
  const conversationTaskIds = new Set([task.task_id, task.conversation?.rootTaskId, ...(task.conversation?.turns.flatMap((turn): string[] => (turn.taskId ? [turn.taskId] : [])) ?? [])])
  return useWorkbench(useShallow((state) => state.snapshot?.control?.commands.filter((item): boolean => conversationTaskIds.has(item.command.task_id)) ?? []))
}

/** Compose reading, submission, receipt and derived conversation presentation state. */
export const useTaskConversationController = ({ scope, row, visible }: { scope: LocalScopeInput; row: TaskViewRow; visible: boolean }) => {
  const reading = useTaskConversationReading({ scope, row, visible })
  const submission = useTaskConversationSubmission({ scope, row })
  const receipts = useTaskConversationReceipts(row.task)
  const task = row.task
  const firstReceipt = receipts[0]
  const seenCommands = new Set<string>()
  const failedSubmissions = [...(reading.details?.failedSubmissions ?? []), ...receipts.filter((receipt): boolean => receipt.result.status === 'rejected').map((receipt) => receipt.command)].filter(
    (command): boolean => {
      if (seenCommands.has(command.command_id)) return false
      seenCommands.add(command.command_id)
      return command.action.kind === 'submit_turn' || command.action.kind === 'edit_turn'
    },
  )
  const entries = conversationEntries(reading.conversation, receipts, task.conversation)
  const status = taskDisplayState(row, reading.connected)
  const disabled = submission.busy || !!reading.session?.archived || !reading.connected || reading.legacyFakeReadOnly
  const groups = conversationTurns(reading.conversation, entries, {
    id: task.conversation?.turns.find((turn): boolean => turn.taskId === task.task_id)?.id ?? task.conversation?.firstTurnId ?? task.task_id,
    taskId: task.task_id,
    taskVersion: task.task_version,
    attempt: 0,
    revision: task.revision,
    order: 0,
    phase: task.phase,
    elapsedMs: reading.pi?.metrics?.elapsedMs ?? 0,
    toolCount: reading.pi?.toolCount ?? 0,
    completedTools: reading.pi?.completedTools ?? 0,
  })
  return { scope, row, visible, ...reading, ...submission, receipts, firstReceipt, failedSubmissions, status, disabled, groups }
}

/** Complete controller state consumed by the task conversation container and sections. */
export type TaskConversationController = ReturnType<typeof useTaskConversationController>

/** Model mode shared with docked composers without threading it through every section prop. */
export const TaskModelModeContext = createContext<'real' | 'fake'>('real')
