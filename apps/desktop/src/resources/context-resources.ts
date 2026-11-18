import type { ImageAttachmentRef, JsonValue } from '@workspace/shared'
import { ImageAttachmentRefSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import type { ImageContent } from '@earendil-works/pi-ai'
import type { PiResources } from '../execution/agent/pi-resources.ts'

import type { PiActorState } from '../execution/agent/pi-actor.ts'
import { verifyPiInputs } from '../execution/agent/pi-verifier.ts'
import { ToolExecutionError } from '../execution/tools/tool-registry.ts'
import { storedImageReference } from './attachments/request-images.ts'

type Resources = Pick<PiResources, 'registry' | 'models' | 'projectSnapshot' | 'readArtifact' | 'readImageAttachment'>

/** Bind offloaded pixels to an existing imported resource; a transcript alone never grants file access. */
export const contextImageReference = (resources: Resources, state: PiActorState, image: ImageContent): ImageAttachmentRef => {
  const ref = storedImageReference(image)
  if (state.authorization?.fileAccess === false) throw new ToolExecutionError('CONTEXT_RESOURCE_DENIED', '图片没有可读取的 Host 引用，未执行 offload。')
  resources.readImageAttachment(state.projectId, ref)
  return ref
}

/** Resolve only handles retained by this actor, then recheck source authority through existing readers. */
export const readContextResource = (resources: Resources, state: PiActorState, input: { id: string; offset: number; length: number }): JsonValue => {
  verifyPiInputs(resources.registry, state, state.agent, resources.projectSnapshot(state.projectId))
  const entry = state.agent.contextResources?.find((entry) => entry.id === input.id)
  if (!entry) throw new ToolExecutionError('CONTEXT_RESOURCE_DENIED', 'Host reference does not belong to this Session.')
  const text = entry.content.map((ref) => resources.readArtifact(state.projectId, ref)).join('')
  if (entry.kind === 'text') return { id: entry.id, offset: input.offset, text: text.slice(input.offset, input.offset + input.length), total: text.length }
  const ref = parseDto(ImageAttachmentRefSchema, JSON.parse(text) as unknown)
  if (ref.projectId !== state.projectId || state.authorization?.fileAccess === false) throw new ToolExecutionError('CONTEXT_RESOURCE_DENIED', 'Offloaded image source is no longer authorized.')
  if (state.agent.mode === 'real' && !resources.models?.resolve(state.agent.model).model.input.includes('image'))
    throw new ToolExecutionError('MODEL_IMAGE_UNSUPPORTED', 'Select an image-capable model to read these pixels.')
  resources.readImageAttachment(state.projectId, ref)
  return { id: entry.id, image: ref }
}
