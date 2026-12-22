import type { LocalProject, LocalScopeInput, LocalSnapshot } from '@workspace/shared/shell'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProfileResources } from '../../src/app/profile-resources.ts'

interface TestProjectResources {
  scope: LocalScopeInput
  revision: () => number
  openProjectFolder: ProfileResources['openProjectFolder']
}

/** Open a temporary folder through the same main-owned project flow without a confirmation dialog. */
export const createTestProject = async (
  resources: TestProjectResources,
  parent: string,
  name: string,
  options: { folder?: string } = {},
): Promise<{ project: LocalProject; snapshot: LocalSnapshot; folder: string }> => {
  const folder = options.folder ?? join(parent, name)
  if (!options.folder) await mkdir(folder, { recursive: true })
  const result = await resources.openProjectFolder({ ...resources.scope, expectedRevision: resources.revision() }, async () => folder)
  if (result.outcome === 'cancelled' || !result.projectId) throw new Error('Test project folder was cancelled')
  const project = result.snapshot.projects.find((row) => row.id === result.projectId)
  if (!project) throw new Error('Test project missing')
  return { project, snapshot: result.snapshot, folder }
}
