import { type WorkspaceTarget, WorkspaceTargetSchema } from '@workspace/shared/resources'
import { parseDto } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { Type, type Static } from 'typebox'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { containsPath } from '../../storage/path-containment.ts'
import { canonicalWorkspacePath, workspaceVersion } from './workspace-fs.ts'

const metadataSchema = Type.Object({ projectId: Type.String(), source: WorkspaceTargetSchema, target: WorkspaceTargetSchema, version: Type.String() }, { additionalProperties: false })
interface SearchOutputCache {
  resolve: (projectId: string, base: string, input: string, grantIds?: readonly string[]) => WorkspaceTarget | undefined
  save: (projectId: string, source: WorkspaceTarget, name: string, content: string, check: () => void, grantIds?: readonly string[]) => Promise<{ target: WorkspaceTarget; bytes: number }>
}

const isAllowedSearchOutputLocation = (root: string, path: string): boolean => containsPath(root, path) && dirname(dirname(path)) === root && /^[a-f0-9-]{36}$/u.test(basename(dirname(path)))

const matchesSearchOutputMetadata = (metadata: Static<typeof metadataSchema>, projectId: string, path: string): boolean =>
  metadata.projectId === projectId && metadata.target.path === path && metadata.target.grantId === 'search-output' && metadata.source.grantId !== 'search-output'

/** Only exact issued files inherit their original search authority; the cache is never a directory grant. */
export const createSearchOutputCache = (directory: string, authorize: (projectId: string, source: WorkspaceTarget, grantIds?: readonly string[]) => void): SearchOutputCache => {
  const root = canonicalWorkspacePath(directory, '.').path
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const path = join(root, entry.name)
      if (Date.now() - lstatSync(path).mtimeMs > 30 * 24 * 60 * 60 * 1000) rmSync(path, { recursive: true, force: true })
    }
  } catch {
    // Cache cleanup is best effort; an unavailable output directory must not prevent opening the Profile.
  }
  const lookup = (projectId: string, base: string, input: string, grantIds?: readonly string[]): Static<typeof metadataSchema> | undefined => {
    const lexical = resolve(base, input)
    const location = canonicalWorkspacePath(base, input)
    if (!containsPath(root, lexical) && !containsPath(root, location.path)) return undefined
    const denied = (): never => {
      throw new ToolExecutionError('FS_ACCESS_DENIED', 'Search output is unavailable, expired or no longer authorized')
    }
    if (!isAllowedSearchOutputLocation(root, location.path)) return denied()
    try {
      const metadataPath = join(dirname(location.path), 'metadata.json')
      const stat = lstatSync(metadataPath)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 262144) return denied()
      const metadata = parseDto(metadataSchema, JSON.parse(readFileSync(metadataPath, 'utf8')))
      if (!matchesSearchOutputMetadata(metadata, projectId, location.path)) return denied()
      authorize(projectId, metadata.source, grantIds)
      const file = lstatSync(location.path, { bigint: true })
      if (!file.isFile() || file.isSymbolicLink() || workspaceVersion(file) !== metadata.version) return denied()
      return metadata
    } catch (error: unknown) {
      if (error instanceof ToolExecutionError) throw error
      return denied()
    }
  }
  return {
    resolve: (projectId: string, base: string, input: string, grantIds?: readonly string[]): WorkspaceTarget | undefined => lookup(projectId, base, input, grantIds)?.target,
    save: async (projectId: string, source: WorkspaceTarget, name: string, content: string, check: () => void, grantIds?: readonly string[]): Promise<{ target: WorkspaceTarget; bytes: number }> => {
      check()
      const original = source.grantId === 'search-output' ? lookup(projectId, source.path, source.path, grantIds)!.source : source
      authorize(projectId, original, grantIds)
      const id = randomUUID()
      const folder = join(root, id)
      await mkdir(folder, { recursive: true, mode: 0o700 })
      try {
        const path = join(folder, basename(name).replaceAll(/[^a-zA-Z0-9._-]/gu, '_'))
        await writeFile(path, content, { flag: 'wx', mode: 0o600 })
        check()
        const location = canonicalWorkspacePath(root, relative(root, path))
        const target: WorkspaceTarget = { id, grantId: 'search-output', ...location }
        const metadata = { projectId, source: original, target, version: workspaceVersion(lstatSync(target.path, { bigint: true })) }
        await writeFile(join(folder, 'metadata.json'), JSON.stringify(metadata), { flag: 'wx', mode: 0o600 })
        check()
        return { target, bytes: Buffer.byteLength(content) }
      } catch (error: unknown) {
        await rm(folder, { recursive: true, force: true })
        throw error
      }
    },
  }
}
