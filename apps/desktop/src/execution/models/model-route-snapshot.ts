import { createHash } from 'node:crypto'
import type { ModelRoute, ModelRouteSnapshot, RecordedModelRoute } from '@workspace/shared/capabilities'
import type { PiState, TaskState } from '@workspace/shared/tasks'
import { canonicalJson } from '@workspace/shared/common'

/** Bind all route configuration, including the Host-only endpoint, without recording that endpoint. */
const snapshotModelRoute = (route: RecordedModelRoute): ModelRouteSnapshot => {
  if ('routeHash' in route) return route
  const { baseURL, ...facts } = route
  return {
    ...facts,
    routeHash: createHash('sha256')
      .update(canonicalJson({ ...facts, baseURL }))
      .digest('hex'),
  }
}

const routeFacts = (route: RecordedModelRoute): string => canonicalJson(snapshotModelRoute(route))

export const sameModelRoute = (route: ModelRoute, recorded: RecordedModelRoute | undefined): boolean => {
  if (!recorded) return false
  if (!('reasoningCapability' in recorded) && route.reasoningCapability) {
    const { reasoningCapability: _capability, ...legacyFacts } = route
    return routeFacts(legacyFacts) === routeFacts(recorded)
  }
  return routeFacts(route) === routeFacts(recorded)
}

/** Project only application-owned model facts; messages, programs and tool artifacts retain their actual content. */
export const snapshotTaskModelRoutes = (task: TaskState): TaskState => ({
  ...task,
  ...(task.agent ? { agent: snapshotAgentModelRoutes(task.agent) } : {}),
  ...(task.reservations ? { reservations: task.reservations.map((row) => (row.model ? { ...row, model: snapshotModelRoute(row.model) } : row)) } : {}),
  children: task.children.map((child) =>
    child.work
      ? {
          ...child,
          work: {
            ...child.work,
            agent: snapshotAgentModelRoutes(child.work.agent),
            ...(child.work.subagent?.modelRoute ? { subagent: { ...child.work.subagent, modelRoute: snapshotModelRoute(child.work.subagent.modelRoute) } } : {}),
          },
        }
      : child,
  ),
})

const snapshotAgentModelRoutes = (agent: PiState): PiState => ({
  ...agent,
  ...(agent.requestModel ? { requestModel: snapshotModelRoute(agent.requestModel) } : {}),
  ...(agent.lifecycle?.model ? { lifecycle: { ...agent.lifecycle, model: snapshotModelRoute(agent.lifecycle.model) } } : {}),
})
