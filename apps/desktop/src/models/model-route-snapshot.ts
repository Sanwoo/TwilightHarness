import { createHash } from 'node:crypto'
import { canonicalJson, type ModelRoute, type ModelRouteSnapshot, type RecordedModelRoute, type PiState, type TaskState } from '@workspace/shared'

/** Bind all route configuration, including the Host-only endpoint, without recording that endpoint. */
export const snapshotModelRoute = (route: RecordedModelRoute): ModelRouteSnapshot => {
  if ('routeHash' in route) return route
  const { baseURL, ...facts } = route
  return {
    ...facts,
    routeHash: createHash('sha256')
      .update(canonicalJson({ ...facts, baseURL }))
      .digest('hex'),
  }
}

export const sameModelRoute = (route: ModelRoute, recorded: RecordedModelRoute | undefined): boolean =>
  !!recorded && canonicalJson(snapshotModelRoute(route)) === canonicalJson(snapshotModelRoute(recorded))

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
