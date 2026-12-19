import { tmpdir } from 'node:os'
import { createWorkspaceChangeReleases } from './workspace-changes-turn.ts'
import { disposeWorkspaceChanges, disposeWorkspaceSession, diffWorkspaceChanges, summaryWorkspaceChanges } from './workspace-changes-diff.ts'
import type { WorkspaceChanges, WorkspaceChangesContext, WorkspaceChangeResources } from './workspace-changes-types.ts'
import { canonicalWorkspacePath } from './workspace-fs.ts'

export type { WorkspaceChanges } from './workspace-changes-types.ts'
export { workspaceChangesExpired } from './workspace-changes-types.ts'

/** Observe awaited extension stages without making capture or presentation faults into Agent failures. */
export const createWorkspaceChanges = (resources: WorkspaceChangeResources): WorkspaceChanges => {
  const context: WorkspaceChangesContext = {
    resources,
    turns: new Map(),
    records: new Map(),
    sessions: new Map(),
    pending: new Set(),
    temporaryRoots: [canonicalWorkspacePath(tmpdir(), '.').path, '/tmp', '/private/tmp'],
    disposed: false,
  }
  const releases = createWorkspaceChangeReleases(context)
  return {
    summary: (sessionId, turnId) => summaryWorkspaceChanges(context, sessionId, turnId),
    diff: (sessionId, turnId, index, signal) => diffWorkspaceChanges(context, sessionId, turnId, index, signal),
    disposeSession: (sessionId) => disposeWorkspaceSession(context, sessionId),
    dispose: async (): Promise<void> => {
      await disposeWorkspaceChanges(context, releases)
    },
  }
}
