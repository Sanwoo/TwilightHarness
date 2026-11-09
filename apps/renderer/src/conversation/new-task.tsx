import { DraftFeedback } from './draft-feedback.tsx'
import { WorktreeSelection } from '../sessions/session-worktree.tsx'
import { type CreateWorktree, imageAdmissionLimits, chatDocument, chatText, type ChatReference, type LocalScopeInput } from '@workspace/contracts'
import { ModelPicker } from '../settings/model-picker.tsx'
import { useChatAttachments, attachmentsPending, chatImageNotice } from './editor/chat-attachment-state.ts'

import { useStructuredDraft } from './editor/structured-drafts.ts'
import { ChatAttachmentButton, ChatAttachmentList, ChatFilePreview } from './editor/chat-attachments.tsx'
import { useEffect, useRef, useState, type ReactElement } from 'react'

import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { TaskComposer } from './task-composer.tsx'
import { useWorkspaceShell } from '../app/workspace-shell.ts'
import { refreshWorkbench, selectWorkbench, useWorkbench, workbenchNavigation } from '../app/workbench-state.ts'
import { useLocalView } from '../app/local-state.ts'
import { usePanelState } from '../app/use-panel-state.ts'
interface NewTaskState {
  confirmed: boolean
  busy: boolean
  message: string
}

/** Create an independent task with local inputs, execution mode and explicit per-task consent. */
export const NewTask = ({ scope, projectId, onCreated }: { scope: LocalScopeInput; projectId: string; onCreated: () => void }): ReactElement => {
  const initialPrompt = useWorkspaceShell((state): string => state.draft)
  const sessionId = useWorkspaceShell((state) => state.sessionId)
  const sourceMode = useWorkbench((state) => state.snapshot?.sessions.entries.find((entry) => entry.id === sessionId)?.source?.mode)
  const [{ confirmed, busy, message }, setPanel] = usePanelState((): NewTaskState => ({
    confirmed: false,
    busy: false,
    message: '',
  }))
  const chatScope = { ...scope, projectId, conversationId: sessionId ?? 'new' }
  const draft = useStructuredDraft(chatScope)
  const mode = draft.document.mode ?? sourceMode ?? 'fake'
  const imageNotice = chatImageNotice(draft.document, mode)
  const attachments = useChatAttachments(chatScope, busy || !draft.ready)
  const [preview, setPreview] = useState<ChatReference | null>(null)
  const [worktree, setWorktree] = useState<CreateWorktree>()
  const lock = useRef(false)
  const seeded = useRef(false)
  useEffect((): void => {
    if (draft.ready && !seeded.current) {
      seeded.current = true
      if (!chatText(draft.document) && initialPrompt) draft.change({ ...draft.document, parts: chatDocument(initialPrompt).parts })
    }
  }, [draft.ready, initialPrompt]) // eslint-disable-line react-hooks/exhaustive-deps
  /** Serialize setup actions while retaining the draft and exposing failures in this panel. */
  const run = async (operation: () => Promise<void>): Promise<void> => {
    if (lock.current) return
    lock.current = true
    setPanel({ busy: true, message: '' })
    try {
      await operation()
    } catch (error: unknown) {
      setPanel({ message: error instanceof Error ? error.message : '操作未完成，内容已保留。请检查模型配置、授权和本机存储。' })
    } finally {
      lock.current = false
      setPanel({ busy: false })
    }
  }
  /** Create from the prepared draft and clear only the input acknowledged by this profile. */
  const createTask = (): Promise<void> =>
    run(async (): Promise<void> => {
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
      const result = await window.harness!.createLocalTask({
        ...scope,
        projectId,
        confirmLocalInputs: true,
        agent: { mode, prompt: prepared.text, confirmModelSend: confirmed, chatInputId: prepared.id },
        ...(sessionId ? { sessionId } : {}),
        ...(worktree ? { worktree } : {}),
      })
      if (useLocalView.getState().snapshot?.scopeId !== scope.scopeId || useLocalView.getState().snapshot?.generation !== scope.generation) return
      await draft.acknowledge(prepared.document)
      if (useLocalView.getState().snapshot?.scopeId !== scope.scopeId || useLocalView.getState().snapshot?.generation !== scope.generation) return
      if (navigation === workbenchNavigation()) {
        selectWorkbench(result.projectId, result.taskId)
        onCreated()
      }
      await refreshWorkbench(scope)
    })
  return (
    <div className="welcome-start">
      {sourceMode ? <p className="conversation-note">此分支尚未执行。发送将使用已固定的截点历史，按当前项目许可开启独立新轮；父分支可能已在截点后执行工具。</p> : null}
      {mode === 'real' ? (
        <div className="mb-4 min-w-0">
          <ModelPicker />
        </div>
      ) : null}
      <WorktreeSelection value={worktree} onChange={setWorktree} disabled={busy} />
      <TaskComposer
        document={draft.document}
        onDocumentChange={draft.change}
        scope={chatScope}
        onFiles={attachments.intake}
        onAttach={attachments.intake}
        onReference={setPreview}
        toolbar={<ChatAttachmentButton disabled={busy || !draft.ready} onAttach={(): void => attachments.intake()} />}
        attachments={
          <div className="chat-input-notes">
            <ChatAttachmentList items={draft.document.attachments} remove={attachments.remove} retry={attachments.retry} open={setPreview} />
          </div>
        }
        mode={mode}
        onModeChange={(mode: 'fake' | 'real'): void => {
          setPanel({ confirmed: false })
          draft.change({ ...draft.document, mode })
        }}
        onSubmit={(): void => {
          void createTask()
        }}
        busy={busy || !draft.ready}
        disabled={!sessionId || (!!worktree && (!worktree.repository.trim() || !worktree.from.trim())) || !draft.ready || attachmentsPending(draft.document, mode) || (mode === 'real' && !confirmed)}
      >
        {mode === 'real' ? (
          <Field orientation="horizontal" className="mt-4">
            <Checkbox id="model-consent" checked={confirmed} disabled={busy} onCheckedChange={(value): void => setPanel({ confirmed: value === true })} />
            <FieldLabel htmlFor="model-consent">授权本次任务使用本机 Key 并发送已授权上下文</FieldLabel>
          </Field>
        ) : null}
      </TaskComposer>
      <p className="composer-caption">
        图片支持 PNG/JPEG/WebP/GIF，单张最多 {imageAdmissionLimits.fileBytes / 1024 ** 2} MiB，每条最多 {imageAdmissionLimits.count} 张、{imageAdmissionLimits.messageBytes / 1024 ** 2} MiB。
      </p>
      <DraftFeedback imageNotice={imageNotice} draft={draft} />
      <ChatFilePreview key={preview?.id ?? 'closed'} scope={chatScope} reference={preview} onClose={(): void => setPreview(null)} />
      {message ? (
        <p role="alert" className="text-destructive text-sm">
          {message}
        </p>
      ) : null}
    </div>
  )
}
