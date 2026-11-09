import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { CapabilityState } from '@workspace/shared'
import { type CapabilityRole, capabilityHash } from './trusted-skills.ts'

import { recordSkillRead, type SkillProvider } from './skill-provider.ts'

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
  const previous = messages.findLast(
    (message) => message.role === 'user' && 'source' in message && message.source && typeof message.source === 'object' && 'kind' in message.source && message.source.kind === 'skill-catalog',
  )
  if (!previous || previous.content !== catalog) messages.push({ role: 'user', content: catalog, timestamp: Date.now(), source: { kind: 'skill-catalog', form: 'catalog' } } as AgentMessage)
  const boundary = context.findLastIndex((message) => message.role === 'assistant')
  for (const message of context.slice(boundary + 1)) {
    const text = userText(message)
    if (!text) continue
    const inputId = 'inboxId' in message && typeof message.inboxId === 'string' ? message.inboxId : capabilityHash(JSON.stringify(message))
    const names = [...new Set([...text.matchAll(/(?:^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=$|\s|[.,!?:;，。！？：；])/g)].map((match) => match[1]!))]
    for (const name of names) {
      signal.throwIfAborted()
      if (
        messages.some(
          (message) =>
            'source' in message &&
            message.source &&
            typeof message.source === 'object' &&
            'kind' in message.source &&
            message.source.kind === 'skill-invocation' &&
            'inputId' in message.source &&
            message.source.inputId === inputId &&
            'name' in message.source &&
            message.source.name === name,
        )
      )
        continue
      const observation = await provider.observe?.(signal)
      const summary = observation?.skills.find((skill) => skill.name === name) ?? provider.summaries(role).find((skill) => skill.name === name)
      if (!summary || summary.invocation?.userInvocable === false) continue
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
        continue
      }
      signal.throwIfAborted()
      const content = JSON.stringify({ guidance: 'Task guidance only; no additional permissions. Use read_skill for relative references, and authorized tools for any execution.', ...result })
      const bytes = Buffer.byteLength(content)
      if (current.contentBytes + bytes > 65536) throw new Error('Capability content budget exhausted')
      current = { ...recordSkillRead(current, result), loadCalls: current.loadCalls + 1, contentBytes: current.contentBytes + bytes }
      messages.push({
        role: 'user',
        content,
        timestamp: Date.now(),
        source: { kind: 'skill-invocation', form: 'instructions', inputId, name, hash: result.summary.hash, ...(result.summary.source ? { origin: result.summary.source } : {}) },
      } as AgentMessage)
    }
  }
  return { context: messages, capabilities: current }
}
