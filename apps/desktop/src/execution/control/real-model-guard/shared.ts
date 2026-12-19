/**
 * Module: execution/control/real-model-guard/shared
 * Responsibility: shared resource facets, route/conversation resolution and chat context helpers for real-model guards.
 * Boundary: reads main state only; no persistence or confirmation side effects.
 */
import { type TaskInput, type TaskState } from '@workspace/shared/tasks'
import type { ChatDocument } from '@workspace/shared/sessions'
import { canonicalJson } from '@workspace/shared/common'
import { modelRouteState, modelSummary, type TrustedConfirmationRequest } from '../../../kernel/policy/index.ts'
import { LocalOperationError } from '../../../storage/local-error.ts'
import { readChatSubmission, validateChatDraft } from '../../../sessions/chat-service.ts'
import type { ConversationResources, ModelChatResources, ProfileScopeResources, TaskApi } from '../../../kernel/contracts/profile.ts'
import type { ChatServiceResources } from '../../../sessions/chat-service.ts'

export type RealModelCommandGuardResources = ChatServiceResources & Pick<ProfileScopeResources, 'assertScope'>

export interface RealModelTurnBinding {
  request: TrustedConfirmationRequest
  binding: string
}

export type SendTaskCommandInput = TaskInput<'sendTaskCommand'>
export type TaskCommandAction = SendTaskCommandInput['command']['action']

const chatContextSummary = (document: ChatDocument): string[] => [
  ...document.parts.flatMap((part): string[] => {
    if (part.kind === 'text') return []
    if (part.kind === 'file') return [`文件引用：${part.label}（版本 ${part.version}${part.mediaType ? `，类型 ${part.mediaType}` : ''}，${part.bytes ?? 0} 字节）`]
    if (part.kind === 'folder') return [`文件夹引用：${part.label}（${part.files.length} 个文件：${part.files.map((file) => file.label).join('、') || '无'}）`]
    return [`历史会话引用：${part.label}（任务 ${part.taskId}，版本 ${part.version}，尝试 ${part.attempt}）`]
  }),
  ...document.attachments.map((item): string => `附件：${item.name}${item.file ? `（${item.file.mediaType ?? '文本'}，${item.file.bytes ?? 0} 字节）` : `（状态 ${item.state}）`}`),
]

export const realModelConversation = (resources: Pick<TaskApi, 'findTask'> & Pick<ConversationResources, 'conversations'>, task: TaskState) => {
  const conversation = (task.conversation?.id ? resources.conversations.findById(task.conversation.id) : undefined) ?? resources.conversations.find(task.taskId)
  const root = conversation ? resources.findTask(conversation.rootTaskId) : task
  const latest = conversation ? (resources.findTask(conversation.latestTaskId) ?? task) : task
  return { conversation, root, latest, conversationId: conversation?.id ?? task.conversation?.id ?? task.taskId }
}

export const realModelRoute = (resources: Pick<ModelChatResources, 'models'>, selection: Parameters<ModelChatResources['models']['planSelection']>[0]) => {
  const planned = resources.models.planSelection(selection)
  const providers = resources.models.view().providers
  return { planned, providers, routeState: modelRouteState(providers, planned.route) }
}

export const realModelRouteBinding = (resources: Pick<ModelChatResources, 'models'>, selection: Parameters<ModelChatResources['models']['planSelection']>[0]) => {
  const { planned, providers, routeState } = realModelRoute(resources, selection)
  return { model: `${planned.route.provider}/${planned.route.id}`, baseURL: planned.route.baseURL, summary: modelSummary(providers, planned.route), routeState }
}

export const realModelSendProject = (resources: RealModelCommandGuardResources, task: TaskState) => {
  const project = resources.projectSnapshot(task.projectId)
  if (!project) throw new LocalOperationError('Local project required')
  if (!project.permissions.modelSend || !task.authorization?.modelSend) throw new LocalOperationError('Model send is not authorized')
  return project
}

export const realModelChatContext = (resources: RealModelCommandGuardResources, projectId: string, chatInputId: string, conversationId: string, text: string) => {
  const chat = readChatSubmission(resources, projectId, chatInputId, conversationId, text)
  const validated = validateChatDraft(resources, projectId, chat.document)
  if (validated.issues.length) throw new LocalOperationError(validated.issues[0])
  return { chatInputId, contextSummary: chatContextSummary(validated.document), document: canonicalJson(validated.document) }
}

export { canonicalJson }
