import type { BlobRef } from '@workspace/shared/common'
import type { PiCreate, TaskState } from '@workspace/shared/tasks'
import { randomUUID } from 'node:crypto'
import type { ModelChatResources, PluginRuntime, ProfileScopeResources } from '../../kernel/contracts/profile.ts'
import type { buildChatContext } from '../../sessions/chat-service.ts'
import { captureInputs } from '../agent/input-dependencies.ts'
import { initialAgentState } from '../agent/pi-actor.ts'
import { initialCapabilities } from '../agent/pi-capabilities.ts'

/** Assemble an initial Agent from the current project's admitted inputs inside the existing commit. */
export const initializeTaskAgent = (
  resources: Pick<PluginRuntime, 'registry' | 'trustedSkills'> & Pick<ProfileScopeResources, 'projectSnapshot'> & Pick<ModelChatResources, 'models'>,
  saved: TaskState,
  agent: PiCreate,
  prompt: BlobRef,
  chatContext: ReturnType<typeof buildChatContext> | undefined,
  modeOnly: boolean,
): TaskState => {
  const project = resources.projectSnapshot(saved.projectId)!
  const inputIds = project.files.filter((file): boolean => file.readable && (!file.mediaType || !!chatContext?.inputIds.includes(file.id))).map((file): string => file.id)
  return {
    ...saved,
    authorization: project.permissions,
    usage: { requests: 0, outputTokens: 0 },
    agent: initialAgentState({
      inputs: captureInputs(saved, project, inputIds),
      sessionId: randomUUID(),
      inputIds,
      mode: agent.mode,
      ...(agent.mode === 'real' ? { model: agent.model ?? resources.models.view().selection! } : {}),
      ...(agent.chatInputId ? { chatInputId: agent.chatInputId } : {}),
      prompt,
      context: chatContext?.context ?? [],
      ...(modeOnly || chatContext?.context.length ? { capabilities: initialCapabilities('main', project.permissions.fileAccess, resources.trustedSkills, false, resources.registry) } : {}),
    }),
  }
}
