/** Public facade for the local Pi subagent host bound to one Host resource scope. */
import { parseDto, snapshotJsonValue } from '@workspace/shared/common'
import { type SubagentSend, SubagentSendSchema } from '@workspace/shared/tasks'
import { randomUUID } from 'node:crypto'
import type { PiResources } from './pi-resources.ts'
import { createSubagentHostContext } from './subagent-host-context.ts'
import { enqueueSubagent, relayTeamMessage, sendParentMessage } from './subagent-host-delivery.ts'
import { disposeSubagents, inspectSubagents, interruptSubagent, settleSubagents, waitSubagents } from './subagent-host-lifecycle.ts'
import { startSubagent } from './subagent-host-start.ts'
import type { SubagentHost, SubagentHostResources } from './subagent-host-contract.ts'

export { continueSubagent, SubagentError, verifySubagentResume, type SubagentParent } from './managed-subagent-continuation.ts'
export { subagentParent, type SubagentHost } from './subagent-host-contract.ts'

const parseSend = (raw: SubagentSend): SubagentSend => structuredClone(parseDto(SubagentSendSchema, snapshotJsonValue(raw)))

const createSubagentHost = (resources: SubagentHostResources): SubagentHost => {
  const context = createSubagentHostContext(resources)
  return {
    // Only the Team host calls this after authenticating membership and validating the content budget.
    relayTeam: (address, childId, content, signal, requestId) => relayTeamMessage(context, address, childId, content, signal, requestId),
    start: (parent, input, mode, signal, requestId, childId) => startSubagent(context, parent, input, mode, signal, requestId, childId),
    send: (address, raw, signal, requestId = randomUUID()) => enqueueSubagent(context, address, parseSend(raw), signal, requestId),
    inspect: (parent, childId) => inspectSubagents(context, parent, childId),
    wait: (parent, childIds, signal, timeoutMs) => waitSubagents(context, parent, childIds, signal, timeoutMs),
    interrupt: (parent, childId) => interruptSubagent(context, parent, childId),
    dispose: (parent, childId) => disposeSubagents(context, parent, childId),
    sendParent: (address, text, requestId) => sendParentMessage(context, address, text, requestId),
    settle: (task) => settleSubagents(context, task),
  }
}

const hosts = new WeakMap<PiResources['scope'], SubagentHost>()

/** Return the singleton local subagent service for one Host resource scope. */
export const subagentHost = (resources: SubagentHostResources): SubagentHost => {
  const existing = hosts.get(resources.scope)
  if (existing) return existing
  const host = createSubagentHost(resources)
  hosts.set(resources.scope, host)
  return host
}
