import { basename, dirname, isAbsolute } from 'node:path'
import {
  workspaceToolSchemas,
  WorkspaceReadResultSchema,
  WorkspaceMutationResultSchema,
  WorkspaceImageResultSchema,
  WorkspaceSearchResultSchema,
  WorkspaceDirectoryResultSchema,
  formatWorkspaceRead,
  parseDto,
  type WorkspaceTarget,
  type WorkspaceToolName,
  type WorkspaceMutationResult,
  type JsonValue,
  type ToolResult,
  type OperationApprovalScope,
  type ImageAttachmentRef,
  type ProcessPolicy,
  type ModelRoute,
  type BlobRef,
  type PermissionPreset,
  imageAdmissionLimits,
  imageMediaTypeForName,
} from '@workspace/shared'

import type { ProjectState } from '../storage/local-schema.ts'
import { type ToolRegistry, ToolExecutionError } from './tool-registry.ts'
import {
  canonicalWorkspacePath,
  missingFile,
  probeWorkspaceFile,
  readWorkspaceBytes,
  readWorkspaceWindow,
  resolveWorkspaceTarget,
  workspaceVersion,
  decodeWorkspaceText,
  writeWorkspaceAtomic,
  workspaceLimits,
  inspectWorkspaceFile,
} from '../resources/workspace/workspace-fs.ts'
import { searchWorkspace } from '../resources/workspace/workspace-search.ts'
import { workspaceFileSecurity } from '../resources/workspace/windows-file-security.ts'
import { imageFacts, type ChatImageType } from '../resources/attachments/chat-image.ts'

interface WorkspaceArguments {
  file_path?: string
  path?: string
  offset?: number
  limit?: number
  content?: string
  old_string?: string
  new_string?: string
  replace_all?: boolean
  pattern?: string
  include?: string
}
interface WorkspaceHost {
  project: (id: string) => ProjectState
  cwd: (taskId: string, sessionId?: string) => string | undefined
  setCwd: (taskId: string, cwd: string, sessionId?: string) => Promise<void>
  grantIds?: (taskId: string, sessionId: string) => readonly string[] | undefined
  preset: (taskId: string, sessionId: string) => PermissionPreset
  artifact: (projectId: string, bytes: Buffer) => BlobRef
  saveImage: (projectId: string, target: WorkspaceTarget, bytes: Buffer, mediaType: ChatImageType) => Promise<ImageAttachmentRef>
  attachment: (projectId: string, path: string) => { ref: ImageAttachmentRef; data: Buffer } | undefined
}
export interface WorkspaceToolExecution {
  mutationTarget: () => WorkspaceTarget | undefined
  authorize: (name: WorkspaceToolName, args: WorkspaceArguments) => Promise<void>
  approval: () => OperationApprovalScope
  beforeExecute: () => Promise<void>
  execute: () => Promise<JsonValue>
  afterExecute: (result: ToolResult) => Promise<void>
  artifacts: () => BlobRef[]
}
export interface WorkspaceFiles {
  releaseSession: (sessionId: string) => void
  clearObservations: () => void
  cwd: (projectId: string, taskId: string, sessionId?: string) => string | undefined
  file: (projectId: string, taskId: string, sessionId: string, path: string) => WorkspaceTarget
  bind: (input: { projectId: string; taskId: string; sessionId: string; signal: AbortSignal; authorized: () => boolean; model: () => ModelRoute | undefined }) => WorkspaceToolExecution
  read: (projectId: string, target: WorkspaceTarget, offset: number, signal?: AbortSignal) => Promise<import('@workspace/shared').WorkspaceReadResult>
  image: (projectId: string, target: WorkspaceTarget) => { data: string; mediaType: ChatImageType }
  check: (projectId: string, target: WorkspaceTarget) => void
  related: (projectId: string, source: WorkspaceTarget, relativePath: string) => WorkspaceTarget
  authorizePath: (projectId: string, taskId: string, sessionId: string, path: string) => WorkspaceTarget
  processPolicy: (projectId: string, taskId: string, sessionId: string, directory?: string) => { cwd: string; policy: ProcessPolicy }
}

/** Observation state is session-owned and intentionally expires on restart; historical results never grant freshness. */
export const createWorkspaceFiles = (host: WorkspaceHost): WorkspaceFiles => {
  const observations = new Map<string, Map<string, string | null>>()
  const cwd = (projectId: string, taskId: string, sessionId?: string): string | undefined => {
    const grants = sessionId ? host.grantIds?.(taskId, sessionId) : undefined
    return host.cwd(taskId, sessionId) ?? host.project(projectId).grants.find((grant) => grant.active && grant.kind === undefined && (!grants || grants.includes(grant.id)))?.root
  }
  const imageTarget = (projectId: string, path: string, base = ''): WorkspaceTarget | undefined => {
    if (!host.project(projectId).permissions.fileAccess) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Project file access is revoked')
    const uri = path.startsWith('attachment://')
    if (!uri && !base && !isAbsolute(path)) return undefined
    const location = uri ? { path, displayPath: path } : canonicalWorkspacePath(base, path)
    const image = host.attachment(projectId, location.path)
    if (image) return { id: image.ref.hash, grantId: 'image-attachment', ...location }
    if (uri) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Image attachment reference is unavailable')
    return undefined
  }
  const resolve = (projectId: string, base: string, path: string, grantIds?: readonly string[]): WorkspaceTarget => {
    const attachment = imageTarget(projectId, path, base)
    if (attachment) return attachment
    const project = host.project(projectId)
    return resolveWorkspaceTarget(projectId, base, path, grantIds ? project.grants.filter((grant) => grantIds.includes(grant.id)) : project.grants)
  }
  const check = (projectId: string, target: WorkspaceTarget, grantIds?: readonly string[]): void => {
    const current = resolve(projectId, target.path, target.displayPath, grantIds)
    if (target.grantId === 'image-attachment') {
      if (current.id !== target.id || current.grantId !== target.grantId) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Image attachment identity changed')
      return
    }
    if (current.id !== target.id || canonicalWorkspacePath(target.path, target.path).path !== target.path) throw new ToolExecutionError('FS_ACCESS_DENIED', 'File target changed after authorization')
  }
  const image = (projectId: string, target: WorkspaceTarget): { bytes: Buffer; mediaType: ChatImageType; version: string } => {
    const attachment = host.attachment(projectId, target.path)
    if (attachment) return { bytes: attachment.data, mediaType: attachment.ref.mediaType, version: attachment.ref.hash }
    const read = readWorkspaceBytes(target, () => check(projectId, target), imageAdmissionLimits.fileBytes)
    const signature = imageFacts(read.bytes).mediaType
    const extension = /\.([^./\\]+)$/u.exec(basename(target.path))?.[1]?.toLowerCase()
    const declared = imageMediaTypeForName(target.path)
    if (extension && declared !== signature) throw new ToolExecutionError('FS_NOT_IMAGE', 'read_image requires a matching PNG/JPEG/WebP/GIF extension, or an extension-less image')
    return { ...read, mediaType: signature }
  }
  return {
    releaseSession: (sessionId) => {
      observations.delete(sessionId)
    },
    clearObservations: () => observations.clear(),
    cwd,
    file: (projectId, taskId, sessionId, path) => {
      try {
        const attachment = imageTarget(projectId, path)
        if (attachment) return attachment
        const base = cwd(projectId, taskId, sessionId)
        if (!base) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Select and authorize a Session working directory first')
        const target = resolve(projectId, base, path, host.grantIds?.(taskId, sessionId))
        inspectWorkspaceFile(target)
        return target
      } catch (error: unknown) {
        if (error instanceof Error && 'code' in error && (error.code === 'EACCES' || error.code === 'EPERM')) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Source file is not readable')
        throw error
      }
    },
    authorizePath: (projectId, taskId, sessionId, path) => resolve(projectId, path, path, host.grantIds?.(taskId, sessionId)),
    processPolicy: (projectId, taskId, sessionId, directory) => {
      const grantIds = host.grantIds?.(taskId, sessionId)
      const base = directory && isAbsolute(directory) ? directory : cwd(projectId, taskId, sessionId)
      if (!base) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Select and authorize a workspace directory first')
      const target = resolve(projectId, base, directory ?? '.', grantIds)
      if (!probeWorkspaceFile(target.path)?.isDirectory()) throw new ToolExecutionError('FS_NOT_DIRECTORY', 'Process cwd must be an authorized existing directory')
      const grants = host.project(projectId).grants.filter((grant) => grant.active && grant.kind === undefined && (!grantIds || grantIds.includes(grant.id)))
      // Reuse B11's physical directory and device/inode checks for every requested process grant.
      grants.forEach((grant) => resolve(projectId, grant.root, '.'))
      const workspace = grants.find((grant) => grant.id === target.grantId)!
      return {
        cwd: target.path,
        policy: { mode: host.preset(taskId, sessionId), workspaceRoot: workspace.root, additionalWritableRoots: grants.filter((grant) => grant !== workspace).map((grant) => grant.root) },
      }
    },
    // Resource identities address the recorded actual target, independently of a later alias removal/retarget.
    check: (projectId, target) => check(projectId, { ...target, displayPath: target.path }),
    related: (projectId, source, relativePath) => {
      check(projectId, { ...source, displayPath: source.path })
      const target = resolve(projectId, dirname(source.path), relativePath, [source.grantId])
      inspectWorkspaceFile(target)
      return target
    },
    read: (projectId, target, offset, signal = new AbortController().signal) => {
      if (target.grantId === 'image-attachment') throw new ToolExecutionError('FS_READ_ONLY', 'Read image attachments with read_image')
      const current = { ...target, displayPath: target.path }
      return readWorkspaceWindow(current, offset, 200, () => check(projectId, current), signal)
    },
    image: (projectId, target) => {
      const read = image(projectId, { ...target, displayPath: target.path })
      return { data: read.bytes.toString('base64'), mediaType: read.mediaType }
    },
    bind: (input) => {
      let name: WorkspaceToolName
      let args: WorkspaceArguments
      let target: WorkspaceTarget
      let base: string
      let before: { bytes: Buffer; version: string; mode: number } | null = null
      let beforeRef: BlobRef | null = null
      let beforeText = true
      let expected: string | null = null
      let absence = false
      let captured = false
      let observedVersion: string | undefined
      let mutation: WorkspaceMutationResult | undefined
      let security: Awaited<ReturnType<typeof workspaceFileSecurity>>
      const guard = (): void => {
        input.signal.throwIfAborted()
        if (!input.authorized()) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Calling task file access is revoked')
        check(input.projectId, target, host.grantIds?.(input.taskId, input.sessionId))
        if (target.grantId === 'image-attachment' && name !== 'read_image')
          throw new ToolExecutionError('FS_READ_ONLY', 'Image attachments are immutable; read with read_image and copy bytes to a workspace file before editing')
        if ((name === 'write' || name === 'edit') && host.preset(input.taskId, input.sessionId) === 'read-only')
          throw new ToolExecutionError('FS_ACCESS_DENIED', 'The Session permission preset is read-only')
      }
      const observe = (version: string | null): void => {
        let session = observations.get(input.sessionId)
        if (!session) observations.set(input.sessionId, (session = new Map()))
        session.set(target.path, version)
      }
      const mutationVersion = (): string | null => {
        const prior = observations.get(input.sessionId)?.get(target.path)
        const current = probeWorkspaceFile(target.path)
        if (name === 'edit' && prior === undefined) throw new ToolExecutionError('FS_NOT_OBSERVED', `cannot modify "${target.path}": file has not been read — read the file, then retry`)
        if (name === 'edit' && prior === null) throw new ToolExecutionError('FS_NOT_FOUND', `cannot edit "${target.path}": not found`)
        if (typeof prior === 'string' && (!current || workspaceVersion(current) !== prior))
          throw new ToolExecutionError('FS_STALE_VERSION', `cannot modify "${target.path}": file changed since it was read — re-read the file, then retry`)
        if (current && typeof prior !== 'string') throw new ToolExecutionError('FS_NOT_OBSERVED', `cannot modify "${target.path}": file has not been read — read the file, then retry`)
        if (current && !current.isFile()) throw new ToolExecutionError('FS_NOT_REGULAR_FILE', `cannot modify "${target.path}": not a regular file`)
        return prior ?? null
      }
      return {
        artifacts: () => (mutation ? [...(mutation.before ? [mutation.before] : []), mutation.after] : beforeRef ? [beforeRef] : []),
        authorize: async (toolName, parameters): Promise<void> => {
          name = toolName
          args = parameters
          const current = cwd(input.projectId, input.taskId, input.sessionId)
          if (!current && !imageTarget(input.projectId, args.file_path ?? args.path ?? '.'))
            throw new ToolExecutionError('FS_ACCESS_DENIED', 'Select and authorize a workspace directory in project settings first')
          base = current ?? ''
          target = resolve(input.projectId, base, args.file_path ?? args.path ?? '.', host.grantIds?.(input.taskId, input.sessionId))
          guard()
          if (name === 'write' || name === 'edit') mutationVersion()
          if (name === 'read_image' && !input.model()?.input.includes('image'))
            throw new ToolExecutionError('MODEL_IMAGE_UNSUPPORTED', `Model "${input.model()?.id ?? 'unknown'}" does not declare image input; switch to an image-capable model to read images`)
          if (base && !host.cwd(input.taskId, input.sessionId)) await host.setCwd(input.taskId, base, input.sessionId)
        },
        approval: (): OperationApprovalScope => ({
          operation: name === 'write' ? '创建或替换工作区文件' : '字面编辑工作区文件',
          target: target.path,
          scope: `Session ${input.sessionId}; directory grant ${target.grantId}`,
          permissions: ['file:write'],
          reason: '用户审批仅允许本次调用修改此实际目标；仍须通过观察版本核验。',
        }),
        mutationTarget: () => (captured ? target : undefined),
        beforeExecute: async (): Promise<void> => {
          guard()
          if (name !== 'write' && name !== 'edit') return
          expected = mutationVersion()
          if (expected !== null) {
            before = readWorkspaceBytes(target, guard)
            if (before.version !== expected) throw new ToolExecutionError('FS_STALE_VERSION', 'File changed before capture — re-read the file, then retry')
            try {
              decodeWorkspaceText(before.bytes, target.path)
            } catch (error: unknown) {
              if (!(error instanceof ToolExecutionError) || error.code !== 'FS_NOT_TEXT') throw error
              beforeText = false
            }
            // B07 awaits this stage before entering the body; the receipt references these immutable bytes.
            beforeRef = host.artifact(input.projectId, before.bytes)
          }
          security = await workspaceFileSecurity()
          captured = true
        },
        execute: async (): Promise<JsonValue> => {
          guard()
          if (name === 'working_directory') {
            if (!probeWorkspaceFile(target.path)?.isDirectory()) throw new ToolExecutionError('FS_NOT_DIRECTORY', 'Working directory must be an authorized existing directory')
            await host.setCwd(input.taskId, target.path, input.sessionId)
            return { cwd: target.path }
          }
          if (name === 'glob' || name === 'grep')
            return searchWorkspace(
              name,
              { pattern: args.pattern!, ...(args.include !== undefined ? { include: args.include } : {}) },
              base,
              target,
              (path) => resolve(input.projectId, base, path, host.grantIds?.(input.taskId, input.sessionId)),
              (child) => {
                input.signal.throwIfAborted()
                if (!input.authorized()) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Calling task file access is revoked')
                check(input.projectId, child, host.grantIds?.(input.taskId, input.sessionId))
              },
              input.signal,
            )
          if (name === 'read' || name === 'read_image') {
            if (target.grantId !== 'image-attachment' && !probeWorkspaceFile(target.path)) {
              absence = true
              throw new ToolExecutionError('FS_NOT_FOUND', `cannot read "${target.path}": not found`)
            }
            try {
              if (name === 'read') {
                const result = await readWorkspaceWindow(target, args.offset ?? 1, args.limit ?? workspaceLimits.readLines, guard, input.signal)
                observedVersion = result.version
                return result
              }
              const read = image(input.projectId, target)
              const ref = host.attachment(input.projectId, target.path)?.ref ?? (await host.saveImage(input.projectId, target, read.bytes, read.mediaType))
              guard()
              observedVersion = read.version
              return { target, version: read.version, image: ref }
            } catch (error: unknown) {
              if (missingFile(error)) {
                absence = true
                throw new ToolExecutionError('FS_NOT_FOUND', `cannot read "${target.path}": not found`)
              }
              throw error
            }
          }
          if (!captured) throw new ToolExecutionError('FS_PREPARE_REQUIRED', 'Mutation requires the awaited beforeExecute stage')
          let content = args.content ?? ''
          let replacements = 0
          if (name === 'edit') {
            const original = decodeWorkspaceText(before!.bytes, target.path)
            const normalized = original.replaceAll('\r\n', '\n')
            const oldString = args.old_string!.replaceAll('\r\n', '\n')
            const newString = args.new_string!.replaceAll('\r\n', '\n')
            if (oldString === newString) throw new ToolExecutionError('FS_EDIT_NOT_FOUND', 'old_string and new_string must differ')
            replacements = normalized.split(oldString).length - 1
            if (!replacements) throw new ToolExecutionError('FS_EDIT_NOT_FOUND', `old_string was not found in "${target.path}"`)
            if (!args.replace_all && replacements > 1)
              throw new ToolExecutionError('FS_AMBIGUOUS_EDIT', `old_string matched ${replacements} times; provide a unique old_string or set replace_all to true`)
            if (Buffer.byteLength(normalized) + replacements * (Buffer.byteLength(newString) - Buffer.byteLength(oldString)) > workspaceLimits.fileBytes)
              throw new ToolExecutionError('FS_SIZE_LIMIT', `Edited content exceeds ${workspaceLimits.fileBytes} bytes`)
            const edited = normalized.split(oldString).join(newString)
            const sample = original.slice(0, 4096)
            const crlf = sample.split('\r\n').length - 1
            content = crlf > sample.split('\n').length - 1 - crlf ? edited.replaceAll('\n', '\r\n') : edited
          }
          const bytes = Buffer.from(content, 'utf8')
          const version = writeWorkspaceAtomic(target, bytes, expected, before?.mode, guard, security)
          mutation = {
            target,
            operation: name === 'edit' ? 'edit' : before ? 'update' : 'create',
            beforeVersion: expected,
            version,
            before: beforeRef,
            beforeText,
            after: host.artifact(input.projectId, bytes),
            replacements,
          }
          return mutation
        },
        afterExecute: async (result): Promise<void> => {
          if (absence) observe(null)
          if (result.error) return
          if (observedVersion) observe(observedVersion)
          if (mutation) observe(mutation.version)
        },
      }
    },
  }
}

export const registerWorkspaceTools = (registry: Pick<ToolRegistry, 'register'>): (() => void) => {
  const descriptions: Record<WorkspaceToolName, string> = {
    read: 'Read a UTF-8 workspace file as numbered lines. offset is 1-based; at most 2000 lines, 2000 chars per line and 50 KiB per window. Use next to continue.',
    read_image:
      'Read PNG/JPEG/WebP/GIF from an authorized workspace file or a Host-provided read-only image path, including attachment:// references. Sources are normalized under the image policy. Requires an image-capable model.',
    write:
      'Atomically create or replace a UTF-8 file, at most 10 MB. Emit file_path first. Read an existing file before overwriting it; stale observations require a re-read. Requires call-bound approval.',
    edit: 'Literally replace old_string with new_string in a previously read file (up to 10 MB). Emit file_path first. A match must be unique unless replace_all is true. Preserves predominant CRLF. Requires call-bound approval.',
    glob: 'Find workspace files by a positive glob, including hidden/ignored files and excluding VCS metadata and traversed symlinks. A basename pattern matches at any depth. Returns up to 100 paths ordered by modification time and explicit search/output limits.',
    grep: 'Search UTF-8 workspace files with a JavaScript Unicode line regex and an optional single positive include glob. Returns at most 250 line previews, with explicit truncation/budget facts. Read matched files before modifying them.',
    working_directory: 'Get or change this Session working directory to an authorized existing directory. Relative paths use the current cwd. Changing cwd never expands directory permissions.',
  }
  const outputSchemas = {
    read: WorkspaceReadResultSchema,
    read_image: WorkspaceImageResultSchema,
    write: WorkspaceMutationResultSchema,
    edit: WorkspaceMutationResultSchema,
    working_directory: WorkspaceDirectoryResultSchema,
    glob: WorkspaceSearchResultSchema,
    grep: WorkspaceSearchResultSchema,
  } satisfies Record<WorkspaceToolName, import('typebox').TSchema>
  const dispose = (Object.keys(workspaceToolSchemas) as WorkspaceToolName[]).map((name) =>
    registry.register({
      name,
      description: descriptions[name],
      version: '1.0.0',
      parameters: workspaceToolSchemas[name],
      roles: ['main', 'agent'],
      permission: 'file',
      initial: true,
      ...(['read', 'glob', 'grep'].includes(name) ? { isConcurrencySafe: (): boolean => true } : {}),
      authorize: (args, context) => {
        if (!context.workspace) throw new ToolExecutionError('FS_UNAVAILABLE', 'Workspace file service is unavailable')
        return context.workspace.authorize(name, args as WorkspaceArguments)
      },
      ...(name === 'write' || name === 'edit' ? { approval: (_args: unknown, context: import('./tool-registry.ts').ToolContext): OperationApprovalScope => context.workspace!.approval() } : {}),
      output: {
        schema: outputSchemas[name],
        render: (_args, value) => {
          if (name === 'read') return [{ type: 'text', text: formatWorkspaceRead(parseDto(WorkspaceReadResultSchema, value)) }]
          if (name === 'read_image') {
            const result = parseDto(WorkspaceImageResultSchema, value)
            const original = result.target.grantId === 'image-attachment' ? undefined : result.image.originalDimensions
            const scaled = original
              ? ` (downscaled from ${original.width} × ${original.height}; multiply image coordinates by ${(original.width / result.image.width).toFixed(2)} (x) and ${(original.height / result.image.height).toFixed(2)} (y) for the original file)`
              : ''
            return [
              {
                type: 'text',
                text: `<path>${result.target.path}</path>\n<type>image</type>\n<content>\n${result.image.mediaType}, ${result.image.width} × ${result.image.height}, ${result.image.bytes} bytes${scaled}\n</content>`,
              },
              { type: 'image', ref: result.image },
            ]
          }
          if (name === 'write' || name === 'edit') {
            const result = parseDto(WorkspaceMutationResultSchema, value)
            return [
              {
                type: 'text',
                text:
                  name === 'write'
                    ? `<path>${result.target.path}</path>\n<type>file</type>\n<content>\n${result.operation === 'create' ? 'Created file' : 'Updated file'}\n</content>`
                    : `The file ${result.target.path} has been updated successfully. Replacements: ${result.replacements}.`,
              },
            ]
          }
          if (name === 'working_directory') return [{ type: 'text', text: JSON.stringify(value) }]
          const result = parseDto(WorkspaceSearchResultSchema, value)
          const body =
            name === 'glob'
              ? result.files.map((file) => file.path).join('\n')
              : result.matches.map((match) => `${match.path}\n  Line ${match.line}: ${match.text}${match.truncated ? '… (line truncated)' : ''}`).join('\n')
          return [
            {
              type: 'text',
              text: `${body || (name === 'glob' ? 'No files found' : 'No matches found')}\n${JSON.stringify({ total: result.total, limit: result.limit, truncated: result.truncated, incomplete: result.incomplete, skipped: result.skipped, visited: result.visited, limits: result.limits })}`,
            },
          ]
        },
        presentation: (_args, value) => ({ renderer: 'general:workspace', data: value }),
      },
      execute: (_args, context) => context.workspace!.execute(),
    }),
  )
  return (): void => dispose.reverse().forEach((release) => release())
}
