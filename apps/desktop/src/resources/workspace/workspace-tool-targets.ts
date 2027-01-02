/**
 * Module: resources/workspace/workspace-tool-targets
 * Responsibility: resolve and reauthorize workspace tool targets, images, cwd and process policy grants.
 * Boundary: uses injected host authorization inputs and workspace filesystem checks; owns no observation state.
 */
import { type WorkspaceTarget, imageAdmissionLimits, imageMediaTypeForName } from '@workspace/shared/resources'
import { normalizeNetworkAllowlist } from '@workspace/shared/tasks'
import { basename, dirname, isAbsolute } from 'node:path'
import { imageFacts, type ChatImageType } from '../attachments/chat-image.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { containsPath } from '../../storage/path-containment.ts'
import {
  canonicalWorkspacePath,
  inspectWorkspaceFile,
  probeWorkspaceFile,
  readWorkspaceBytes,
  readWorkspaceWindow,
  resolveReadableWorkspaceTarget,
  resolveWorkspaceTarget,
  validateGrantRoot,
} from './workspace-fs.ts'
import type { WorkspaceHost, WorkspaceToolContext } from './workspace-tool-context.ts'

const readableRootsFor = (host: WorkspaceHost): readonly { pluginId: string; root: string }[] => host.readableRoots?.() ?? []

/** Reauthorize a cached search source against current project and grant state before exposing cache output. */
export const authorizeSearchOutputSource = (host: WorkspaceHost, projectId: string, source: WorkspaceTarget, grantIds?: readonly string[]): void => {
  const project = host.project(projectId)
  if (!project.permissions.fileAccess) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Project file access is revoked')
  const current = resolveReadableWorkspaceTarget(
    projectId,
    source.path,
    source.path,
    project.grants.filter((grant) => grant.id === source.grantId && (!grantIds || grantIds.includes(grant.id))),
    readableRootsFor(host),
  )
  if (current.id !== source.id || current.path !== source.path) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Search source authority changed')
}

/** Resolve a Session working directory, falling back to the first active plain directory grant. */
export const workspaceCwd = (host: WorkspaceHost, projectId: string, taskId: string, sessionId?: string): string | undefined => {
  const grants = sessionId ? host.grantIds?.(taskId, sessionId) : undefined
  return host.cwd(taskId, sessionId) ?? host.project(projectId).grants.find((grant) => grant.active && grant.kind === undefined && (!grants || grants.includes(grant.id)))?.root
}

/** Revalidate the project's active folder grant and return its canonical root for read-only project Git probes. */
export const resolveProjectRoot = (host: WorkspaceHost, projectId: string): string | undefined => {
  const project = host.project(projectId)
  if (!project.permissions.fileAccess) return undefined
  const grant = project.grants.find((grant) => grant.active && grant.kind === undefined)
  if (!grant) return undefined
  validateGrantRoot(grant)
  return grant.root
}

/** Resolve a read-only Host image attachment path before falling back to workspace path resolution. */
export const imageTarget = (host: WorkspaceHost, projectId: string, path: string, base = ''): WorkspaceTarget | undefined => {
  if (!host.project(projectId).permissions.fileAccess) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Project file access is revoked')
  const uri = path.startsWith('attachment://')
  if (!uri && !base && !isAbsolute(path)) return undefined
  const location = uri ? { path, displayPath: path } : canonicalWorkspacePath(base, path)
  const image = host.attachment(projectId, location.path)
  if (image) return { id: image.ref.hash, grantId: 'image-attachment', ...location }
  if (uri) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Image attachment reference is unavailable')
  return undefined
}

/** Resolve a requested path through images, cached search outputs and finally authorized project grants or read-only plugin roots. */
export const resolveWorkspaceToolTarget = (context: WorkspaceToolContext, projectId: string, base: string, path: string, grantIds?: readonly string[]): WorkspaceTarget => {
  const attachment = imageTarget(context.host, projectId, path, base)
  if (attachment) return attachment
  const output = context.outputs?.resolve(projectId, base, path, grantIds)
  if (output) return output
  const project = context.host.project(projectId)
  return resolveReadableWorkspaceTarget(projectId, base, path, grantIds ? project.grants.filter((grant) => grantIds.includes(grant.id)) : project.grants, readableRootsFor(context.host))
}

/** Resolve writable workspace resources (present/resources) without exposing read-only plugin package roots. */
const resolveGrantWorkspaceToolTarget = (context: WorkspaceToolContext, projectId: string, base: string, path: string, grantIds?: readonly string[]): WorkspaceTarget => {
  const attachment = imageTarget(context.host, projectId, path, base)
  if (attachment) return attachment
  const output = context.outputs?.resolve(projectId, base, path, grantIds)
  if (output) return output
  const project = context.host.project(projectId)
  return resolveWorkspaceTarget(projectId, base, path, grantIds ? project.grants.filter((grant) => grantIds.includes(grant.id)) : project.grants)
}

/** Verify a previously issued target still resolves to the same identity and normalized path. */
export const checkWorkspaceToolTarget = (context: WorkspaceToolContext, projectId: string, target: WorkspaceTarget, grantIds?: readonly string[]): void => {
  const current = resolveWorkspaceToolTarget(context, projectId, target.path, target.displayPath, grantIds)
  if (target.grantId === 'image-attachment') {
    if (current.id !== target.id || current.grantId !== target.grantId) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Image attachment identity changed')
    return
  }
  if (current.id !== target.id || current.readOnly !== target.readOnly || current.pluginId !== target.pluginId || canonicalWorkspacePath(target.path, target.path).path !== target.path)
    throw new ToolExecutionError('FS_ACCESS_DENIED', 'File target changed after authorization')
}

/** Read bounded image bytes for an authorized target and validate declared extension/media signature. */
export const readImageTarget = (context: WorkspaceToolContext, projectId: string, target: WorkspaceTarget): { bytes: Buffer; mediaType: ChatImageType; version: string } => {
  const attachment = context.host.attachment(projectId, target.path)
  if (attachment) return { bytes: attachment.data, mediaType: attachment.ref.mediaType, version: attachment.ref.hash }
  const read = readWorkspaceBytes(target, () => checkWorkspaceToolTarget(context, projectId, target), imageAdmissionLimits.fileBytes)
  const signature = imageFacts(read.bytes).mediaType
  const extension = /\.([^./\\]+)$/u.exec(basename(target.path))?.[1]?.toLowerCase()
  const declared = imageMediaTypeForName(target.path)
  if (extension && declared !== signature) throw new ToolExecutionError('FS_NOT_IMAGE', 'read_image requires a matching PNG/JPEG/WebP/GIF extension, or an extension-less image')
  return { ...read, mediaType: signature }
}

/** Resolve and inspect a Session file path for tool access, mapping OS permission errors to denied. */
export const authorizeWorkspaceFile = (context: WorkspaceToolContext, projectId: string, taskId: string, sessionId: string, path: string): WorkspaceTarget => {
  try {
    const attachment = imageTarget(context.host, projectId, path)
    if (attachment) return attachment
    const base = workspaceCwd(context.host, projectId, taskId, sessionId)
    if (!base) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Select and authorize a Session working directory first')
    const target = resolveGrantWorkspaceToolTarget(context, projectId, base, path, context.host.grantIds?.(taskId, sessionId))
    inspectWorkspaceFile(target)
    return target
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && (error.code === 'EACCES' || error.code === 'EPERM')) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Source file is not readable')
    throw error
  }
}

/** Check an issued resource target using its recorded actual path independent of later aliases. */
export const checkIssuedWorkspaceTarget = (context: WorkspaceToolContext, projectId: string, target: WorkspaceTarget): void => {
  checkWorkspaceToolTarget(context, projectId, { ...target, displayPath: target.path })
}

/** Resolve a relative resource path beside an authorized source using only that source grant. */
export const relatedWorkspaceTarget = (context: WorkspaceToolContext, projectId: string, source: WorkspaceTarget, relativePath: string): WorkspaceTarget => {
  checkIssuedWorkspaceTarget(context, projectId, source)
  const target = resolveWorkspaceToolTarget(context, projectId, dirname(source.path), relativePath, [source.grantId])
  inspectWorkspaceFile(target)
  return target
}

/** Read one bounded line window from an issued target unless it addresses an immutable image attachment. */
export const readWorkspaceToolTarget = (
  context: WorkspaceToolContext,
  projectId: string,
  target: WorkspaceTarget,
  offset: number,
  signal: AbortSignal,
): Promise<import('@workspace/shared/resources').WorkspaceReadResult> => {
  if (target.grantId === 'image-attachment') throw new ToolExecutionError('FS_READ_ONLY', 'Read image attachments with read_image')
  const current = { ...target, displayPath: target.path }
  return readWorkspaceWindow(current, offset, 200, () => checkWorkspaceToolTarget(context, projectId, current), signal)
}

/** Return base64 image data for a resource image target. */
export const imageWorkspaceToolTarget = (context: WorkspaceToolContext, projectId: string, target: WorkspaceTarget): { data: string; mediaType: ChatImageType } => {
  const read = readImageTarget(context, projectId, { ...target, displayPath: target.path })
  return { data: read.bytes.toString('base64'), mediaType: read.mediaType }
}

/** Derive process cwd and write policy from authorized active workspace directory grants. */
export const workspaceProcessPolicy = (
  context: WorkspaceToolContext,
  projectId: string,
  taskId: string,
  sessionId: string,
  directory?: string,
): { cwd: string; policy: import('@workspace/shared/capabilities').ProcessPolicy } => {
  const grantIds = context.host.grantIds?.(taskId, sessionId)
  // An absolute directory already proves the target grant; avoid session cwd lookups that fail while a worktree is pending.
  const absoluteDirectory = directory !== undefined && isAbsolute(directory) ? directory : undefined
  const sessionCwd = absoluteDirectory ? undefined : workspaceCwd(context.host, projectId, taskId, sessionId)
  const base = absoluteDirectory ?? sessionCwd
  if (!base) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Select and authorize a workspace directory first')
  const target = resolveWorkspaceToolTarget(context, projectId, base, directory ?? '.', grantIds)
  if (!probeWorkspaceFile(target.path)?.isDirectory()) throw new ToolExecutionError('FS_NOT_DIRECTORY', 'Process cwd must be an authorized existing directory')
  const grants = context.host.project(projectId).grants.filter((grant) => grant.active && grant.kind === undefined && (!grantIds || grantIds.includes(grant.id)))
  // Reuse workspace's physical directory and device/inode checks for every requested process grant.
  grants.forEach((grant) => resolveWorkspaceToolTarget(context, projectId, grant.root, '.'))
  const workspace =
    grants.find((grant) => grant.id === target.grantId) ?? (target.readOnly ? ((sessionCwd ? grants.find((grant) => containsPath(grant.root, sessionCwd)) : undefined) ?? grants[0]) : undefined)
  if (!workspace) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Select and authorize a workspace directory first')
  return {
    cwd: target.path,
    policy: {
      mode: context.host.preset(taskId, sessionId),
      workspaceRoot: workspace.root,
      additionalWritableRoots: grants.filter((grant) => grant !== workspace).map((grant) => grant.root),
      networkAllowlist: normalizeNetworkAllowlist(context.host.networkAllowlist?.(projectId, taskId, sessionId) ?? []),
      readDenyPaths: [...new Set(context.host.readDenyPaths?.() ?? [])],
    },
  }
}
