import { matchesSchema } from '@workspace/shared/common'
import { type TaskState, type PiState, taskTerminal } from '@workspace/shared/tasks'
import type { LocalProject } from '@workspace/shared/shell'

import { toolPin, type ToolName } from './pi-capabilities.ts'
import type { TSchema } from 'typebox'
import type { ToolRegistry } from '../tools/tool-registry.ts'

/** Check immutable input pins against current authorized metadata without replacing any saved pins. */
export const verifyPiInputs = (registry: ToolRegistry, task: TaskState, agent: PiState, project: LocalProject | undefined): void => {
  const inputs = agent.inputs
  if (!inputs?.complete) throw new Error('Incomplete input version record')
  if (!project || project.id !== task.projectId) throw new Error('Project scope unavailable')
  for (const pin of inputs.files)
    if (
      !project.permissions.fileAccess ||
      !project.files.some(
        (file): boolean =>
          file.readable && file.id === pin.fileId && file.version === pin.version && file.hash === pin.hash && project.grants.some((grant): boolean => grant.id === file.grantId && grant.active),
      )
    )
      throw new Error('Input version or permission changed')
  if (inputs.skills.some((pin): boolean => !agent.capabilities?.usedSkills.some((row): boolean => !row.source && row.name === pin.name && row.version === pin.version && row.hash === pin.hash)))
    throw new Error('Input skill version changed')
  for (const pin of inputs.tools) {
    if (registry.isWithdrawn(pin)) continue
    const live = toolPin(pin.name as ToolName, registry)
    if (pin.version !== live.version || pin.hash !== live.hash) throw new Error('Input tool version changed')
  }
}

/** Completion requires a saved reply, consumed input and resolved effects, independently of model termination. */
export const verifyPiCompletion = (registry: ToolRegistry, task: TaskState, actorId: string | null, project: LocalProject | undefined, readBlob: (ref: PiState['prompt']) => string): void => {
  const agent = task.agent!
  const owned = task.children.filter(
    (row) =>
      !row.work?.subagent &&
      ((!row.work && !actorId) || (row.work?.parentId === (actorId ?? task.taskId) && (!actorId || row.work.parentAttempt === task.children.find((child) => child.id === actorId)?.attempt))),
  )
  verifyPiInputs(registry, task, agent, project)
  if (!agent.draft || !readBlob(agent.draft).trim()) throw new Error('Missing final reply')
  if (agent.pendingInputs.length) throw new Error('Unconsumed user input')
  const schema = task.children.find((child) => child.id === actorId)?.work?.activation?.outputSchema
  if (schema && !matchesSchema(schema as TSchema, JSON.parse(readBlob(agent.draft)))) throw new Error('Child output does not match this activation schema')
  if (owned.some((child): boolean => !!child.work?.required && !child.work.startRejection && child.phase !== 'completed') || owned.some((child): boolean => !taskTerminal(child.phase)))
    throw new Error('Required subtasks incomplete')
  if (task.tools.some((tool): boolean => !tool.result && (!tool.actorId || tool.actorId === (actorId ?? task.taskId)))) throw new Error('Unresolved tool effect')
  for (const child of owned.filter((row): boolean => row.phase === 'completed')) {
    if (!child.work?.agent.draft || !readBlob(child.work.agent.draft).trim()) throw new Error('Completed child has no reply')
    verifyPiInputs(registry, task, child.work.agent, project)
  }
}
