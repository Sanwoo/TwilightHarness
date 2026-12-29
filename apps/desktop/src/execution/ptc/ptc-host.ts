/** PTC host owner: profile-local environment registry and bound execution lifecycle entry points. */
import type { PtcSettings } from '@workspace/shared/capabilities'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import type { WorkspaceFiles } from '../../resources/workspace/workspace-tools.ts'
import { createPtcBinding } from './ptc-binding.ts'
import { invalidatePtcEnvironments } from './ptc-environment.ts'
import type { Environment, PtcExecution, PtcHost, PtcHostContext } from './ptc-types.ts'
export type { PtcExecution, PtcHost }

const hosts = new Set<PtcHost>()
/** Close and release every live profile-local PTC host. */
export const disposePtcHosts = async (): Promise<void> => {
  await Promise.all([...hosts].map((host) => host.close()))
}

/** Only this profile-local owner holds live actor environments. Programs and results use the ordinary session journal. */
export const createPtcHost = (processes: Pick<ProcessHost, 'startNode' | 'support'>, workspace: Pick<WorkspaceFiles, 'processPolicy'>, settings: () => PtcSettings): PtcHost => {
  const owners = new Map<string, Environment>()
  const environments = new Set<Environment>()
  let closed = false
  const context: PtcHostContext = { processes, workspace, settings, owners, environments, isClosed: () => closed }
  const host: PtcHost = {
    invalidate: (filter): Promise<void> => invalidatePtcEnvironments(context, filter),
    isActive: (projectId): boolean => [...environments].some((entry) => entry.projectId === projectId && entry.busy),
    close: async (): Promise<void> => {
      closed = true
      await invalidatePtcEnvironments(context)
      hosts.delete(host)
    },
    bind: (input) => createPtcBinding(context, input),
  }
  hosts.add(host)
  return host
}
