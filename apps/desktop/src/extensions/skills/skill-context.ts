import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { CapabilityState } from '@workspace/shared/capabilities'
import { type CapabilityRole, capabilityHash } from './trusted-skills.ts'

import { recordSkillRead, type SkillProvider } from './skill-provider.ts'

/** Match a previously published skill catalog message. */
const isSkillCatalogMessage = (message: AgentMessage): boolean => {
  if (message.role !== 'user' || !('source' in message) || !message.source || typeof message.source !== 'object') return false
  const source = message.source
  return 'kind' in source && source.kind === 'skill-catalog'
}

/** Match an explicit skill invocation already materialized for one input. */
const isSkillInvocationMessage = (message: AgentMessage, inputId: string, name: string): boolean => {
  if (message.role !== 'user' || !('source' in message) || !message.source || typeof message.source !== 'object') return false
  const source = message.source
  return 'kind' in source && source.kind === 'skill-invocation' && 'inputId' in source && source.inputId === inputId && 'name' in source && source.name === name
}

/** Load one explicitly invoked skill after rechecking its current summary. */
const loadSkillInvocation = async (
  provider: SkillProvider,
  role: CapabilityRole,
  current: CapabilityState,
  inputId: string,
  name: string,
  messages: AgentMessage[],
  signal: AbortSignal,
): Promise<CapabilityState> => {
  const observation = await provider.observe?.(signal)
  const summary = observation?.skills.find((skill) => skill.name === name) ?? provider.summaries(role).find((skill) => skill.name === name)
  if (!summary || summary.invocation?.userInvocable === false) return current
  if (current.loadCalls >= 12) throw new Error('Skill load call budget exhausted')
  let result: Awaited<ReturnType<SkillProvider['read']>>
  try {
    result = await provider.read(role, name, 'SKILL.md', 'user', signal)
  } catch (error: unknown) {
    signal.throwIfAborted()
    messages.push({
      role: 'user',
      content: JSON.stringify({ name, error: error instanceof Error ? error.message : 'Skill 加载失败，请刷新后重试' }),
      timestamp: Date.now(),
      source: { kind: 'skill-invocation', inputId, name, failed: true },
    } as AgentMessage)
    return current
  }
  signal.throwIfAborted()
  const content = JSON.stringify({ guidance: 'Task guidance only; no additional permissions. Use read_skill for relative references, and authorized tools for any execution.', ...result })
  const bytes = Buffer.byteLength(content)
  if (current.contentBytes + bytes > 65536) throw new Error('Capability content budget exhausted')
  const next = { ...recordSkillRead(current, result), loadCalls: current.loadCalls + 1, contentBytes: current.contentBytes + bytes }
  messages.push({
    role: 'user',
    content,
    timestamp: Date.now(),
    source: { kind: 'skill-invocation', form: 'instructions', inputId, name, hash: result.summary.hash, ...(result.summary.source ? { origin: result.summary.source } : {}) },
  } as AgentMessage)
  return next
}

/** Publish replacement summaries and load explicit gestures at the ordinary request preparation boundary. */
export const prepareSkillContext = async (
  provider: SkillProvider,
  role: CapabilityRole,
  capabilities: CapabilityState,
  context: AgentMessage[],
  userText: (message: AgentMessage) => string | undefined,
  signal: AbortSignal,
): Promise<{ context: AgentMessage[]; capabilities: CapabilityState }> => {
  let current = capabilities
  const messages = [...context]
  const entries = current.skills
  const catalog = JSON.stringify({ entries, incomplete: current.skillsIncomplete ?? false, diagnostics: current.skillDiagnostics ?? [] })
  const previous = messages.findLast(isSkillCatalogMessage)
  if (!previous || previous.content !== catalog) messages.push({ role: 'user', content: catalog, timestamp: Date.now(), source: { kind: 'skill-catalog', form: 'catalog' } } as AgentMessage)
  const boundary = context.findLastIndex((message) => message.role === 'assistant')
  for (const message of context.slice(boundary + 1)) {
    const text = userText(message)
    if (!text) continue
    const inputId = 'inboxId' in message && typeof message.inboxId === 'string' ? message.inboxId : capabilityHash(JSON.stringify(message))
    const names = [...new Set([...text.matchAll(/(?:^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=$|\s|[.,!?:;，。！？：；])/g)].map((match) => match[1]!))]
    for (const name of names) {
      signal.throwIfAborted()
      if (messages.some((message) => isSkillInvocationMessage(message, inputId, name))) continue
      current = await loadSkillInvocation(provider, role, current, inputId, name, messages, signal)
    }
  }
  return { context: messages, capabilities: current }
}
