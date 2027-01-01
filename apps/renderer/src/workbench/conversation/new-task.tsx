import { type ChatReference, type ChatScope, type CreateWorktree, chatDocument, chatText } from '@workspace/shared/sessions'
import type { LocalScopeInput, LocalSnapshot } from '@workspace/shared/shell'
import { WorktreeSelection } from '../sessions/session-worktree.tsx'
import { ModelCatalogAlerts } from '../../settings/model-catalog-status.tsx'
import { ModelOnboardingCard } from '../../settings/model-onboarding.tsx'
import { useModelPicker } from '../../settings/model-picker-hook.tsx'
import { hasAvailableModel } from '../../settings/model-readiness.ts'
import { DraftFeedback } from './draft-feedback.tsx'
import { attachmentSubmitState, useChatAttachments } from './editor/chat-attachment-state.ts'

import { useEffect, useEffectEvent, useRef, useState, type ReactElement } from 'react'
import { settleAsync } from '../../app/async-result.ts'
import { ChatAttachmentButton, ChatAttachmentList, ChatFilePreview } from './editor/chat-attachments.tsx'
import { useStructuredDraft } from './editor/structured-drafts.ts'

import { isTestHarness } from '../../app/clients/desktop-bridge.ts'
import { useLocalView } from '../../app/local-state.ts'
import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { useWorkbench } from '../workbench-state.ts'
import { useWorkspaceShell } from '../workspace-shell.ts'
import { useMergeState } from '../../hooks/use-merge-state.ts'
import { createSessionDraft } from '../../app/session-draft.ts'
import { createNewTask } from '../execution/task-submission-operations.ts'
import { TaskComposer } from './task-composer.tsx'

interface NewTaskState {
  busy: boolean
  message: string
}

interface NewTaskPanelProps {
  chatScope: ChatScope
  sourceMode: 'fake' | 'real' | undefined
  draft: ReturnType<typeof useStructuredDraft>
  attachments: ReturnType<typeof useChatAttachments>
  imageNotice: string
  preview: ChatReference | null
  busy: boolean
  disabled: boolean
  modelReady: boolean
  models: LocalSnapshot['models'] | undefined
  message: string
  worktree: CreateWorktree | undefined
  worktreeReady: boolean
  onCreate: () => void
  onPreview: (reference: ChatReference | null) => void
  onWorktreeChange: (worktree: CreateWorktree | undefined) => void
  onWorktreeOptionsAvailableChange: (available: boolean) => void
}

const workspaceDrafts = createSessionDraft<{ worktree: CreateWorktree | undefined }>()

const useSeedTaskDraft = (draft: ReturnType<typeof useStructuredDraft>, draftReady: boolean, initialPrompt: string): void => {
  const seeded = useRef(false)
  const seedPrompt = useEffectEvent((): void => {
    if (!chatText(draft.document) && initialPrompt) draft.change({ ...draft.document, parts: chatDocument(initialPrompt).parts })
  })
  useEffect((): void => {
    if (draftReady && !seeded.current) {
      seeded.current = true
      seedPrompt()
    }
  }, [draftReady, initialPrompt])
}

const NewTaskPanel = (props: NewTaskPanelProps): ReactElement => {
  const picker = useModelPicker(undefined)
  return (
    <div className="welcome-start">
      {props.sourceMode ? <p className="conversation-note">此分支尚未执行。发送将使用已固定的截点历史，按当前项目许可开启独立新轮；父分支可能已在截点后执行工具。</p> : null}
      {props.modelReady ? (
        <>
          <ModelCatalogAlerts />
          <WorktreeSelection scope={props.chatScope} value={props.worktree} onChange={props.onWorktreeChange} disabled={props.busy} onOptionsAvailableChange={props.onWorktreeOptionsAvailableChange} />
          <TaskComposer
            document={props.draft.document}
            onDocumentChange={props.draft.change}
            scope={props.chatScope}
            onFiles={props.attachments.intake}
            onAttach={props.attachments.intake}
            onReference={props.onPreview}
            toolbar={
              <>
                <ChatAttachmentButton count={props.draft.document.attachments.length} disabled={props.busy || !props.draft.ready} onAttach={(): void => props.attachments.intake()} />
                {picker?.controls ? <div className="model-picker">{picker.controls}</div> : null}
              </>
            }
            aboveEditor={picker?.notices}
            attachments={<ChatAttachmentList items={props.draft.document.attachments} remove={props.attachments.remove} retry={props.attachments.retry} open={props.onPreview} />}
            disabled={(!!props.worktree && (!props.worktreeReady || !props.worktree.repository.trim() || !props.worktree.from.trim())) || !props.draft.ready || props.disabled}
            onSubmit={props.onCreate}
            busy={props.busy || !props.draft.ready}
          />
          <DraftFeedback imageNotice={props.imageNotice} draft={props.draft} />
          <ChatFilePreview key={props.preview?.id ?? 'closed'} scope={props.chatScope} reference={props.preview} onClose={(): void => props.onPreview(null)} />
          {props.message ? (
            <p role="alert" className="text-destructive text-sm">
              {props.message}
            </p>
          ) : null}
        </>
      ) : (
        <ModelOnboardingCard models={props.models} />
      )}
    </div>
  )
}

/** Create an independent real-model task; no execution adapter is selectable from product input. */
export const NewTask = ({ scope, projectId, sessionId, onCreated }: { sessionId: string; scope: LocalScopeInput; projectId: string; onCreated: () => void }): ReactElement => {
  const initialPrompt = useWorkspaceShell((state): string => state.draft)
  const sourceMode = useWorkbench((state) => state.snapshot?.sessions.entries.find((entry) => entry.id === sessionId)?.source?.mode)
  const harnessTask = isTestHarness()
  const models = useLocalView((state) => state.snapshot?.models)
  const modelReady = harnessTask || hasAvailableModel(models)
  const [{ busy, message }, setPanel] = useMergeState((): NewTaskState => ({
    busy: false,
    message: '',
  }))
  const chatScope = { ...scope, projectId, conversationId: sessionId }
  const draft = useStructuredDraft(chatScope)
  const attachments = useChatAttachments(chatScope, busy || !draft.ready)
  const { pending: attachmentsPending, notice: imageNotice } = attachmentSubmitState(draft.document, attachments.pending)
  const [preview, setPreview] = useState<ChatReference | null>(null)
  const [worktreeReady, setWorktreeReady] = useState(false)
  const workspace = workspaceDrafts.useDraft(scope, JSON.stringify([projectId, sessionId]), { worktree: undefined })
  const { worktree } = workspace.value
  const lock = useRef(false)
  const draftReady = draft.ready
  useSeedTaskDraft(draft, draftReady, initialPrompt)
  /** Serialize setup actions while retaining the draft and exposing failures in this panel. */
  const run = async (operation: () => Promise<void>): Promise<void> => {
    if (lock.current) return
    lock.current = true
    setPanel({ busy: true, message: '' })
    const outcome = await settleAsync(operation)
    if (!outcome.ok) setPanel({ message: ipcErrorMessage(outcome.error, '操作未完成，内容已保留。请检查模型配置、授权和本机存储。') })
    lock.current = false
    setPanel({ busy: false })
  }
  const createTask = (): Promise<void> =>
    run(async (): Promise<void> => {
      await createNewTask({ scope, projectId, sessionId, draft, harnessTask, worktree, worktreeReady, workspace, setPanel, onCreated })
    })
  return (
    <NewTaskPanel
      chatScope={chatScope}
      sourceMode={sourceMode}
      draft={draft}
      attachments={attachments}
      imageNotice={imageNotice}
      preview={preview}
      busy={busy}
      disabled={attachmentsPending}
      modelReady={modelReady}
      models={models}
      message={message}
      worktree={worktree}
      worktreeReady={worktreeReady}
      onCreate={(): void => {
        void createTask()
      }}
      onPreview={setPreview}
      onWorktreeChange={(worktree): void => workspace.change({ worktree })}
      onWorktreeOptionsAvailableChange={setWorktreeReady}
    />
  )
}
