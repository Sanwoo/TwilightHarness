import { type ChatReference, type ChatScope, type CreateWorktree, chatDocument, chatText } from '@workspace/shared/sessions'
import type { ModelSelection } from '@workspace/shared/capabilities'
import type { LocalScopeInput, LocalSnapshot } from '@workspace/shared/shell'
import { imageAdmissionLimits } from '@workspace/shared/resources'
import { useLocation } from 'react-router'
import { useShallow } from 'zustand/react/shallow'
import { WorktreeSelection } from '../sessions/session-worktree.tsx'
import { ModelCatalogAlerts } from '../../settings/model-catalog-status.tsx'
import { ModelOnboardingCard } from '../../settings/model-onboarding.tsx'
import { useModelCatalogRefresh, useModelSelectionChooser } from '../../settings/model-picker-state.ts'
import { ModelPickerControls, type ModelPickerOption } from '../../settings/model-picker-parts.tsx'
import { hasAvailableModel, hasUsableModel, providerModelsReady, unavailableModelReason } from '../../settings/model-readiness.ts'
import { DraftFeedback } from './draft-feedback.tsx'
import { attachmentSubmitState, useChatAttachments } from './editor/chat-attachment-state.ts'
import { desktopClient } from '../../app/clients/sessions.ts'

import { useEffect, useEffectEvent, useRef, useState, type ReactElement } from 'react'
import { settleAsync } from '../../app/async-result.ts'
import { ChatAttachmentButton, ChatAttachmentList, ChatFilePreview } from './editor/chat-attachments.tsx'
import { useStructuredDraft } from './editor/structured-drafts.ts'

import { isTestHarness } from '../../app/clients/desktop-bridge.ts'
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
  modelReady: boolean
  models: LocalSnapshot['models'] | undefined
  message: string
  worktree: CreateWorktree | undefined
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
  harnessTask: boolean
  worktree: CreateWorktree | undefined
  workspace: Draft<{ worktree: CreateWorktree | undefined }>
  setPanel: (update: Partial<NewTaskState>) => void
  onCreated: () => void
}

/** Create from the prepared draft and clear only the input acknowledged by this profile. */
const createNewTask = async ({ scope, projectId, sessionId, draft, harnessTask, worktree, workspace, setPanel, onCreated }: CreateTaskInput): Promise<void> => {
  const navigation = workbenchNavigation()
  const models = useLocalView.getState().snapshot?.models
  if (!harnessTask && !hasUsableModel(models)) {
    setPanel({ message: unavailableModelReason(models) })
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

const buildModelOptions = (models: LocalSnapshot['models'] | undefined): ModelPickerOption[] =>
  models?.providers.flatMap((provider) =>
    providerModelsReady(provider)
      ? provider.catalog.models.map((model) => ({
          value: JSON.stringify([provider.id, model.id]),
          label: `${provider.name} / ${model.name}`,
          providerId: provider.id,
          providerName: provider.name,
          modelName: model.name,
          reasoning: model.reasoning,
          ...(model.badge ? { badge: model.badge } : {}),
          selection: { provider: provider.id, model: model.id },
        }))
      : [],
  ) ?? []

/** New-task picker uses the page-owned catalog refresh so onboarding and ready views request each catalog once. */
const NewTaskModelPicker = (): ReactElement | null => {
  const { pathname } = useLocation()
  const { models, scopeId, generation } = useLocalView(useShallow((state) => ({ models: state.snapshot?.models, scopeId: state.snapshot?.scopeId, generation: state.snapshot?.generation })))
  const options = buildModelOptions(models)
  const providerIds = models?.providers.map((provider) => provider.id).join('\n') ?? ''
  const { error, pending, setError, select } = useModelSelectionChooser(undefined, scopeId, generation)
  if (!models || !scopeId || generation === undefined) return null
  const selected: ModelSelection | null = models.selection
  const value = selected ? JSON.stringify([selected.provider, selected.model]) : ''
  const available = options.find((option) => option.value === value)
  return (
    <div className="model-picker">
      <ModelPickerControls
        pathname={pathname}
        value={value}
        available={available}
        options={options}
        selected={selected}
        pending={pending}
        providerIds={providerIds}
        scopeId={scopeId}
        generation={generation}
        setError={setError}
        onChoose={select}
      />
      {selected && !available ? (
        <p role="status" className="model-picker-notice">
          原模型 {selected.provider} / {selected.model} 不可用，请重新选择。
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="model-picker-notice">
          {error}
        </p>
      ) : null}
    </div>
  )
}

const NewTaskPanel = (props: NewTaskPanelProps): ReactElement => (
  <div className="welcome-start">
    {props.sourceMode ? <p className="conversation-note">此分支尚未执行。发送将使用已固定的截点历史，按当前项目许可开启独立新轮；父分支可能已在截点后执行工具。</p> : null}
    {props.modelReady ? (
      <>
        <ModelCatalogAlerts />
        <WorktreeSelection value={props.worktree} onChange={props.onWorktreeChange} disabled={props.busy} />
        <TaskComposer
          document={props.draft.document}
          onDocumentChange={props.draft.change}
          scope={props.chatScope}
          onFiles={props.attachments.intake}
          onAttach={props.attachments.intake}
          onReference={props.onPreview}
          toolbar={
            <div className="composer-tools">
              <NewTaskModelPicker />
              <ChatAttachmentButton count={props.draft.document.attachments.length} disabled={props.busy || !props.draft.ready} onAttach={(): void => props.attachments.intake()} />
            </div>
          }
          attachments={
            <div className="chat-input-notes">
              <ChatAttachmentList items={props.draft.document.attachments} remove={props.attachments.remove} retry={props.attachments.retry} open={props.onPreview} />
            </div>
          }
          disabled={(!!props.worktree && (!props.worktree.repository.trim() || !props.worktree.from.trim())) || !props.draft.ready || props.disabled}
          onSubmit={props.onCreate}
          busy={props.busy || !props.draft.ready}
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
      </>
    ) : (
      <ModelOnboardingCard models={props.models} />
    )}
  </div>
)

/** Create an independent real-model task; no execution adapter is selectable from product input. */
export const NewTask = ({ scope, projectId, sessionId, onCreated }: { sessionId: string; scope: LocalScopeInput; projectId: string; onCreated: () => void }): ReactElement => {
  const initialPrompt = useWorkspaceShell((state): string => state.draft)
  const sourceMode = useWorkbench((state) => state.snapshot?.sessions.entries.find((entry) => entry.id === sessionId)?.source?.mode)
  const harnessTask = isTestHarness()
  const models = useLocalView((state) => state.snapshot?.models)
  const scopeId = useLocalView((state) => state.snapshot?.scopeId)
  const generation = useLocalView((state) => state.snapshot?.generation)
  const modelReady = harnessTask || hasAvailableModel(models)
  const refreshProviderIds =
    models?.providers
      .filter((provider) => provider.hasKey)
      .map((provider) => provider.id)
      .join('\n') ?? ''
  useModelCatalogRefresh(scopeId, generation, refreshProviderIds)
  const [{ busy, message }, setPanel] = useMergeState((): NewTaskState => ({
    busy: false,
    message: '',
  }))
  const chatScope = { ...scope, projectId, conversationId: sessionId }
  const draft = useStructuredDraft(chatScope)
  const { pending: attachmentsPending, notice: imageNotice } = attachmentSubmitState(draft.document)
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
    const outcome = await settleAsync(operation)
    if (!outcome.ok) setPanel({ message: ipcErrorMessage(outcome.error, '操作未完成，内容已保留。请检查模型配置、授权和本机存储。') })
    lock.current = false
    setPanel({ busy: false })
  }
  const createTask = (): Promise<void> =>
    run(async (): Promise<void> => {
      await createNewTask({ scope, projectId, sessionId, draft, harnessTask, worktree, workspace, setPanel, onCreated })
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
      onCreate={(): void => {
        void createTask()
      }}
      onPreview={setPreview}
      onWorktreeChange={(worktree): void => workspace.change({ worktree })}
    />
  )
}
