/** Conversation execution public surface: bounded view projection and turn lifecycle delegation. */
import type { ConversationView } from '@workspace/shared/sessions'
import type { goalHost } from '../../automation/goals/goal-host.ts'
import type { ExecutionPolicyResources, ModelChatResources, PluginRuntime, ProfileScopeResources, TaskApi } from '../../kernel/contracts/profile.ts'
import type { ChatServiceResources } from '../../sessions/chat-service.ts'
import type { ConversationState } from '../../sessions/conversation-store.ts'

export type ConversationExecutionResources = ChatServiceResources &
  Pick<ProfileScopeResources, 'revision'> &
  Pick<ExecutionPolicyResources, 'executionPolicy'> &
  Pick<TaskApi, 'readTask' | 'createTurnTask' | 'updateTask'> &
  Pick<ModelChatResources, 'buildChatContext' | 'runtimeKey' | 'verifyChatInput'> &
  Pick<PluginRuntime, 'trustedSkills'>

/** Project bounded Session Inbox facts; acceptance never stands in for model execution. */
export const conversationView = (state: ConversationState, goals?: ReturnType<typeof goalHost>): ConversationView => ({
  id: state.id,
  rootTaskId: state.rootTaskId,
  firstTurnId: state.firstTurnId,
  latestTaskId: state.latestTaskId,
  revision: state.revision,
  held: state.held,
  turnCount: state.turns.length,
  turns: [...new Map([...state.turns.filter((turn) => ['waiting', 'claimed', 'processing'].includes(turn.status)).slice(0, 50), ...state.turns.slice(-50)].map((turn) => [turn.id, turn])).values()],
  ...(state.questions ? { questions: state.questions } : {}),
  ...(state.goal ? { goal: goals?.get(state) ?? { ...state.goal, activation: 'disarmed' as const } } : {}),
  ...(state.plan ? { plan: { active: state.plan.active, pending: state.plan.pending } } : {}),
})

export { advanceConversation } from './conversation-advance.ts'
export { receiveConversation } from './conversation-receive.ts'
export { verifyConversationHistory } from './conversation-turns.ts'
