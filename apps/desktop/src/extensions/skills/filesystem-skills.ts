/**
 * Filesystem skill provider facade and profile-owned provider registry.
 * One profile owns selected roots, confirmed catalogs and all watcher handles.
 */
import type { SkillRoot } from '@workspace/shared/capabilities'
import { createFilesystemSkillProvider } from './filesystem-skill-provider.ts'
import type { SkillCatalog, SkillProvider } from './skill-provider.ts'
import type { TrustedSkills } from './trusted-skills.ts'

/** Public surface for one profile's filesystem skill provider. */
export interface FilesystemSkills {
  configure: (roots: SkillRoot[]) => Promise<void>
  catalog: (projectId?: string, signal?: AbortSignal, refresh?: boolean) => Promise<SkillCatalog>
  provider: (projectId: string, builtin: TrustedSkills) => SkillProvider
  invalidate: () => void
  subscribe: (listener: () => void) => () => void
  dispose: () => Promise<void>
}

const providers = new Set<FilesystemSkills>()

/** Dispose every live filesystem skill provider, cancelling watchers and clearing catalogs. */
export const disposeFilesystemSkills = async (): Promise<void> => {
  await Promise.all([...providers].map((provider) => provider.dispose()))
}

/** Create and register a filesystem skill provider for one profile scope. */
export const createFilesystemSkills = (initial: SkillRoot[] = []): FilesystemSkills => {
  const provider = createFilesystemSkillProvider(initial, (disposed) => {
    providers.delete(disposed)
  })
  providers.add(provider)
  return provider
}
