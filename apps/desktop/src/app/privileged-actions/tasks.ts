import { canonicalJson } from '@workspace/shared/common'
import type { CreatedTask, TaskInput } from '@workspace/shared/tasks'
import { committedPiTranscript, restorePiTranscript } from '../../execution/agent/pi-recovery.ts'
import { realModelChatContext } from '../../execution/control/real-model-guard/index.ts'
import { parseForkSeed } from '../../sessions/history-pin.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'
import { externalLinkConfirmation, modelRouteState, modelSummary, openSourceFileConfirmation, type TrustedConfirmation } from '../../kernel/policy/index.ts'
import { requireConfirmation } from '../guarded-operation.ts'
import type { ProfileController } from '../profile-controller.ts'
import type { ExecutionResources, ProfileScopeResources } from '../profile-resources.ts'
import { confirmRealModelTask } from './models.ts'

/** Resolve local task authority for one guarded creation input. */
const localTaskControl = (resources: Pick<ProfileScopeResources, 'assertScope'> & Pick<ExecutionResources, 'taskControl'>, input: TaskInput<'createLocalTask'>) => {
  resources.assertScope(input)
  if (!resources.taskControl) throw new LocalOperationError('当前任务会话已失效，请刷新工作区后重试。')
  return resources.taskControl
}

/** Inspect the project, fork and model route before real-model task confirmation. */
const planRealLocalTask = (controller: Pick<ProfileController, 'use'>, input: TaskInput<'createLocalTask'>) =>
  controller.use((resources) => {
    localTaskControl(resources, input)
    const project = resources.projectSnapshot(input.projectId)
    if (!project) throw new LocalOperationError('项目不存在或已删除，请刷新工作区后重试。')
    const chatContext = input.agent.chatInputId ? realModelChatContext(resources, input.projectId, input.agent.chatInputId, input.sessionId ?? input.forkId ?? 'new', input.agent.prompt) : null
    const contextSummary = chatContext?.contextSummary
    const branchId = input.forkId ?? input.sessionId
    const catalog = branchId ? resources.conversations.catalog() : undefined
    const forkEntry = catalog?.entries.find((entry): boolean => entry.id === branchId && entry.projectId === input.projectId && !!entry.source)
    const forkSource = forkEntry?.source
    const fork = forkSource
      ? (() => {
          if (!forkSource.seed) throw new LocalOperationError('分支缺少已确认的持久种子，请重新创建分支。')
          const seed = parseForkSeed(JSON.parse(resources.readArtifact(input.projectId, forkSource.seed)) as unknown)
          const source = seed.task
          if (!source.agent || source.taskId !== forkSource.taskId || source.version !== forkSource.version || source.attempt !== forkSource.attempt || seed.boundary !== forkSource.boundary)
            throw new LocalOperationError('分支来源身份无法核验。')
          if (source.agent.mode === 'fake' && !resources.executionPolicy.allowFakeModel) throw new LocalOperationError('演示会话不能作为正式任务的分支来源。')
          const messages = committedPiTranscript(restorePiTranscript(source.agent, source.messages, (ref) => resources.readArtifact(input.projectId, ref))).filter(
            (message) => message.role !== 'system',
          )
          const sourceTitle = catalog?.entries.find((entry): boolean => entry.id === forkSource.conversationId && entry.projectId === input.projectId)?.title
          return {
            sourceConversationId: forkSource.conversationId,
            ...(sourceTitle ? { sourceTitle } : {}),
            sourceTaskId: forkSource.taskId,
            sourceVersion: forkSource.version,
            sourceAttempt: forkSource.attempt,
            ...(forkSource.boundary !== undefined ? { boundary: forkSource.boundary } : {}),
            messages: messages.length,
            bytes: Buffer.byteLength(JSON.stringify(messages)),
          }
        })()
      : undefined
    const selection = resources.models.planSelection(input.agent.model)
    const providers = resources.models.view().providers
    return {
      resources,
      selection: selection.selection,
      routeState: modelRouteState(providers, selection.route),
      chatContext,
      confirmation: {
        project: { id: project.id, name: project.name },
        model: `${selection.route.provider}/${selection.route.id}`,
        baseURL: selection.route.baseURL,
        summary: modelSummary(providers, selection.route),
        prompt: input.agent.prompt,
        ...(contextSummary?.length ? { contextSummary } : {}),
        ...(fork ? { fork } : {}),
      },
    }
  })

export const createLocalTaskGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: TaskInput<'createLocalTask'>): Promise<CreatedTask> => {
  const planned = await planRealLocalTask(controller, input)
  await confirmRealModelTask(trusted, planned.confirmation)
  const resources = planned.resources
  localTaskControl(resources, input)
  // Load any unsettled catalog only after confirmation, off the Profile mutation queue, and bind the resulting route.
  const { model } = await resources.models.prepare(planned.selection)
  resources.assertScope(input)
  if (canonicalJson(modelRouteState(resources.models.view().providers, model)) !== canonicalJson(planned.routeState)) throw new LocalOperationError('模型端点已在确认期间变化，请刷新后重试。')
  return controller.use((current) => {
    const control = localTaskControl(current, input)
    const currentChatContext = input.agent.chatInputId ? realModelChatContext(current, input.projectId, input.agent.chatInputId, input.sessionId ?? input.forkId ?? 'new', input.agent.prompt) : null
    if (canonicalJson(currentChatContext) !== canonicalJson(planned.chatContext)) throw new LocalOperationError('结构化输入上下文已变化，请刷新后重新确认。')
    const create = (): Promise<CreatedTask> =>
      control.create(input.projectId, { ...input.agent, mode: 'real', model: planned.selection }, input.forkId, input.worktree, input.sessionId, {
        selection: planned.selection,
        route: model,
        binding: planned.routeState,
        chatDocument: planned.chatContext?.document ?? null,
      })
    return current.modelTransaction ? current.modelTransaction(create) : create()
  })
}
export const openWebLinkGuarded = async (resolveDestination: () => Promise<string>, trusted: TrustedConfirmation, openExternal: (url: string) => Promise<void>): Promise<void> => {
  const destination = await resolveDestination()
  await requireConfirmation(trusted, externalLinkConfirmation(destination))
  // Recheck task authority after the prompt so revocation cannot dispatch a stale link.
  const current = await resolveDestination()
  if (current !== destination) throw new LocalOperationError('外部链接目标已在确认期间变化，请重新打开。')
  await openExternal(current)
}

export interface SourceFileTarget {
  path: string
  version: string
}

export const openSourceFileGuarded = async (resolveTarget: () => Promise<SourceFileTarget>, trusted: TrustedConfirmation, openPath: (path: string) => Promise<string>): Promise<{ opened: true }> => {
  const target = await resolveTarget()
  await requireConfirmation(trusted, openSourceFileConfirmation(target.path, target.version))
  // Authorization or file content may have changed while the trusted prompt was open; require the same path and version.
  const current = await resolveTarget()
  if (current.path !== target.path || current.version !== target.version) throw new LocalOperationError('源文件授权或内容已在确认期间变化，请重新打开。')
  const error = await openPath(current.path)
  if (error) throw new LocalOperationError('系统应用未能打开源文件。')
  return { opened: true }
}
