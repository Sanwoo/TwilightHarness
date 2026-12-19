import { type ChatReference, type ChatScope, type CreateWorktree, chatDocument, chatText } from '@workspace/shared/sessions'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { imageAdmissionLimits } from '@workspace/shared/resources'
import { WorktreeSelection } from '../sessions/session-worktree.tsx'
import { ModelCatalogAlerts, ModelPicker } from '../../settings/model-picker.tsx'
import { DraftFeedback } from './draft-feedback.tsx'
import { attachmentSubmitState, useChatAttachments } from './editor/chat-attachment-state.ts'
import { desktopClient } from '../../app/clients/sessions.ts'

import { useEffect, useEffectEvent, useRef, useState, type ReactElement } from 'react'
import { ChatAttachmentButton, ChatAttachmentList, ChatFilePreview } from './editor/chat-attachments.tsx'
import { useStructuredDraft } from './editor/structured-drafts.ts'

import { useLocalView } from '../../app/local-state.ts'
import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { refreshWorkbench, selectWorkbench, useWorkbench, workbenchNavigation } from '../workbench-state.ts'
import { useWorkspaceShell } from '../workspace-shell.ts'
import { useMergeState } from '../../hooks/use-merge-state.ts'
import { createSessionDraft, type Draft } from '../../app/session-draft.ts'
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
  message: string
  worktree: CreateWorktree | undefined
  mode: 'fake' | 'real'
  onCreate: () => void
  onPreview: (reference: ChatReference | null) => void
  onWorktreeChange: (worktree: CreateWorktree | undefined) => void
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

interface CreateTaskInput {
  scope: LocalScopeInput
  projectId: string
  sessionId: string
  draft: ReturnType<typeof useStructuredDraft>
  mode: 'fake' | 'real'
  worktree: CreateWorktree | undefined
  workspace: Draft<{ worktree: CreateWorktree | undefined }>
  setPanel: (update: Partial<NewTaskState>) => void
  onCreated: () => void
}

/** Create from the prepared draft and clear only the input acknowledged by this profile. */
const createNewTask = async ({ scope, projectId, sessionId, draft, mode, worktree, workspace, setPanel, onCreated }: CreateTaskInput): Promise<void> => {
  const navigation = workbenchNavigation()
  const models = useLocalView.getState().snapshot?.models
  if (
    mode === 'real' &&
    !models?.providers.some((provider) => provider.id === models.selection?.provider && provider.hasKey && provider.catalog.models.some((model) => model.id === models.selection?.model))
  ) {
    setPanel({ message: '请先配置模型与 Key，再发送此任务。文件和历史仍可使用。' })
    return
  }
  const prepared = await draft.prepare(mode)
  const result = await desktopClient.createLocalTask({
    ...scope,
    projectId,
    confirmLocalInputs: true,
    agent: { mode, prompt: prepared.text, chatInputId: prepared.id },
    sessionId,
    ...(worktree ? { worktree } : {}),
  })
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

const NewTaskPanel = (props: NewTaskPanelProps): ReactElement => (
  <div className="welcome-start">
    {props.sourceMode ? <p className="conversation-note">此分支尚未执行。发送将使用已固定的截点历史，按当前项目许可开启独立新轮；父分支可能已在截点后执行工具。</p> : null}
    {props.mode === 'real' ? (
      <div className="mb-4 min-w-0">
        <ModelPicker />
        <ModelCatalogAlerts />
      </div>
    ) : null}
    <WorktreeSelection value={props.worktree} onChange={props.onWorktreeChange} disabled={props.busy} />
    <TaskComposer
      document={props.draft.document}
      onDocumentChange={props.draft.change}
      scope={props.chatScope}
      onFiles={props.attachments.intake}
      onAttach={props.attachments.intake}
      onReference={props.onPreview}
      toolbar={<ChatAttachmentButton count={props.draft.document.attachments.length} disabled={props.busy || !props.draft.ready} onAttach={(): void => props.attachments.intake()} />}
      attachments={
        <div className="chat-input-notes">
          <ChatAttachmentList items={props.draft.document.attachments} remove={props.attachments.remove} retry={props.attachments.retry} open={props.onPreview} />
        </div>
      }
      mode={props.mode}
      onModeChange={(mode: 'fake' | 'real'): void => {
        props.draft.change({ ...props.draft.document, mode })
      }}
      onSubmit={props.onCreate}
      busy={props.busy || !props.draft.ready}
      disabled={(!!props.worktree && (!props.worktree.repository.trim() || !props.worktree.from.trim())) || !props.draft.ready || props.disabled}
    />
    <p className="composer-caption">
      PNG、JPEG、WebP、GIF · 单张 ≤ {imageAdmissionLimits.fileBytes / 1024 ** 2} MiB · 每条最多 {imageAdmissionLimits.count} 张 / {imageAdmissionLimits.messageBytes / 1024 ** 2} MiB
    </p>
    <DraftFeedback imageNotice={props.imageNotice} draft={props.draft} />
    <ChatFilePreview key={props.preview?.id ?? 'closed'} scope={props.chatScope} reference={props.preview} onClose={(): void => props.onPreview(null)} />
    {props.message ? (
      <p role="alert" className="text-destructive text-sm">
        {props.message}
      </p>
    ) : null}
  </div>
)

/** Create an independent task with local inputs and execution mode; main owns real-model confirmation. */
export const NewTask = ({ scope, projectId, sessionId, onCreated }: { sessionId: string; scope: LocalScopeInput; projectId: string; onCreated: () => void }): ReactElement => {
  const initialPrompt = useWorkspaceShell((state): string => state.draft)
  const sourceMode = useWorkbench((state) => state.snapshot?.sessions.entries.find((entry) => entry.id === sessionId)?.source?.mode)
  const [{ busy, message }, setPanel] = useMergeState((): NewTaskState => ({
    busy: false,
    message: '',
  }))
  const chatScope = { ...scope, projectId, conversationId: sessionId }
  const draft = useStructuredDraft(chatScope)
  const mode = draft.document.mode ?? sourceMode ?? 'fake'
  const { pending: attachmentsPending, notice: imageNotice } = attachmentSubmitState(draft.document, mode)
  const attachments = useChatAttachments(chatScope, busy || !draft.ready)
  const [preview, setPreview] = useState<ChatReference | null>(null)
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
    try {
      await operation()
    } catch (error: unknown) {
      setPanel({ message: ipcErrorMessage(error, '操作未完成，内容已保留。请检查模型配置、授权和本机存储。') })
    } finally {
      lock.current = false
      setPanel({ busy: false })
    }
  }
  const createTask = (): Promise<void> =>
    run(async (): Promise<void> => {
      await createNewTask({ scope, projectId, sessionId, draft, mode: mode as 'fake' | 'real', worktree, workspace, setPanel, onCreated })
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
      message={message}
      worktree={worktree}
      mode={mode}
      onCreate={(): void => {
        void createTask()
      }}
      onPreview={setPreview}
      onWorktreeChange={(worktree): void => workspace.change({ worktree })}
    />
  )
}
