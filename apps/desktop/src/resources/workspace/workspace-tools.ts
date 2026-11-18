import type {
  BlobRef,
  ImageAttachmentRef,
  JsonValue,
  ModelRoute,
  OperationApprovalScope,
  PermissionPreset,
  ProcessPolicy,
  ToolResult,
  WorkspaceMutationResult,
  WorkspaceSearchValue,
  WorkspaceTarget,
  WorkspaceToolName,
} from '@workspace/shared'
import {
  WorkspaceDirectoryResultSchema,
  WorkspaceImageResultSchema,
  WorkspaceMutationResultSchema,
  WorkspaceReadResultSchema,
  WorkspaceSearchValueSchema,
  formatWorkspaceRead,
  imageAdmissionLimits,
  imageMediaTypeForName,
  workspaceToolSchemas,
} from '@workspace/shared/resources'
import { parseDto } from '@workspace/shared/common'
import { basename, dirname, isAbsolute } from 'node:path'

import { imageFacts, type ChatImageType } from '../attachments/chat-image.ts'
import { workspaceFileSecurity } from './windows-file-security.ts'
import {
  canonicalWorkspacePath,
  decodeWorkspaceText,
  inspectWorkspaceFile,
  missingFile,
  probeWorkspaceFile,
  readWorkspaceBytes,
  readWorkspaceWindow,
  resolveWorkspaceTarget,
  workspaceLimits,
  workspaceVersion,
  writeWorkspaceAtomic,
} from './workspace-fs.ts'
import { searchWorkspace } from './workspace-search.ts'
import { formatWorkspaceSearch, projectWorkspaceSearch } from './workspace-search-presentation.ts'
import { createSearchOutputCache } from './workspace-search-output.ts'
import type { ProjectState } from '../../storage/profile-storage-schema.ts'
import { defineTool, ToolExecutionError, type ToolDefinition, type ToolRegistry } from '../../execution/tools/tool-registry.ts'

type WorkspaceCall = { [Name in WorkspaceToolName]: [name: Name, args: import('typebox').Static<(typeof workspaceToolSchemas)[Name]>] }[WorkspaceToolName]
interface WorkspaceHost {
  searchOutputDirectory?: string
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
  authorize: (...call: WorkspaceCall) => Promise<void>
  approval: () => OperationApprovalScope
  beforeExecute: () => Promise<void>
  execute: () => Promise<JsonValue>
  afterExecute: (result: ToolResult) => Promise<void>
  artifacts: () => BlobRef[]
}
export interface WorkspaceFiles {
  releaseSession: (sessionId: string) => void
  clearObservations: () => void
  cancelSearches: (projectId?: string) => Promise<void>
  cwd: (projectId: string, taskId: string, sessionId?: string) => string | undefined
  file: (projectId: string, taskId: string, sessionId: string, path: string) => WorkspaceTarget
  bind: (input: {
    projectId: string
    taskId: string
    sessionId: string
    signal: AbortSignal
    authorized: () => boolean
    model: () => ModelRoute | undefined
    nested?: boolean
  }) => WorkspaceToolExecution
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
  const searches = new Set<{ projectId: string; sessionId: string; controller: AbortController; done: Promise<void> }>()
  const outputs = host.searchOutputDirectory
    ? createSearchOutputCache(host.searchOutputDirectory, (projectId, source, grantIds) => {
        const project = host.project(projectId)
        if (!project.permissions.fileAccess) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Project file access is revoked')
        const current = resolveWorkspaceTarget(
          projectId,
          source.path,
          source.path,
          project.grants.filter((grant) => grant.id === source.grantId && (!grantIds || grantIds.includes(grant.id))),
        )
        if (current.id !== source.id || current.path !== source.path) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Search source authority changed')
      })
    : undefined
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
    const output = outputs?.resolve(projectId, base, path, grantIds)
    if (output) return output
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
      for (const search of searches) if (search.sessionId === sessionId) search.controller.abort()
    },
    clearObservations: () => observations.clear(),
    cancelSearches: async (projectId) => {
      const active = [...searches].filter((search) => !projectId || search.projectId === projectId)
      active.forEach((search) => search.controller.abort())
      await Promise.all(active.map((search) => search.done))
    },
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
      // Reuse workspace's physical directory and device/inode checks for every requested process grant.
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
      let invocation: WorkspaceCall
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
        const [name] = invocation
        input.signal.throwIfAborted()
        if (!input.authorized()) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Calling task file access is revoked')
        check(input.projectId, target, host.grantIds?.(input.taskId, input.sessionId))
        if (target.grantId === 'image-attachment' && name !== 'read_image')
          throw new ToolExecutionError('FS_READ_ONLY', 'Image attachments are immutable; read with read_image and copy bytes to a workspace file before editing')
        if (target.grantId === 'search-output' && name !== 'read' && name !== 'grep')
          throw new ToolExecutionError('FS_READ_ONLY', 'Search output is read-only; use read or grep on the exact output file')
        if ((name === 'write' || name === 'edit') && host.preset(input.taskId, input.sessionId) === 'read-only')
          throw new ToolExecutionError('FS_ACCESS_DENIED', 'The Session permission preset is read-only')
      }
      const observe = (version: string | null): void => {
        let session = observations.get(input.sessionId)
        if (!session) observations.set(input.sessionId, (session = new Map()))
        session.set(target.path, version)
      }
      const mutationVersion = (): string | null => {
        const [name] = invocation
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
        authorize: async (...call): Promise<void> => {
          invocation = call
          const [name, args] = call
          const path = 'file_path' in args ? args.file_path : (args.path ?? '.')
          const current = cwd(input.projectId, input.taskId, input.sessionId)
          if (!current && !imageTarget(input.projectId, path)) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Select and authorize a workspace directory in project settings first')
          base = current ?? ''
          target = resolve(input.projectId, base, path, host.grantIds?.(input.taskId, input.sessionId))
          guard()
          if (name === 'write' || name === 'edit') mutationVersion()
          if (name === 'read_image' && !input.model()?.input.includes('image'))
            throw new ToolExecutionError('MODEL_IMAGE_UNSUPPORTED', `Model "${input.model()?.id ?? 'unknown'}" does not declare image input; switch to an image-capable model to read images`)
          if (base && !host.cwd(input.taskId, input.sessionId)) await host.setCwd(input.taskId, base, input.sessionId)
        },
        approval: (): OperationApprovalScope => ({
          operation: invocation[0] === 'write' ? '创建或替换工作区文件' : '字面编辑工作区文件',
          target: target.path,
          scope: `Session ${input.sessionId}; directory grant ${target.grantId}`,
          permissions: ['file:write'],
          reason: '用户审批仅允许本次调用修改此实际目标；仍须通过观察版本核验。',
        }),
        mutationTarget: () => (captured ? target : undefined),
        beforeExecute: async (): Promise<void> => {
          const [name] = invocation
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
            // The tool broker awaits this stage before entering the body; the receipt references these immutable bytes.
            beforeRef = host.artifact(input.projectId, before.bytes)
          }
          security = await workspaceFileSecurity()
          captured = true
        },
        execute: async (): Promise<JsonValue> => {
          const [name, args] = invocation
          guard()
          if (name === 'working_directory') {
            if (!probeWorkspaceFile(target.path)?.isDirectory()) throw new ToolExecutionError('FS_NOT_DIRECTORY', 'Working directory must be an authorized existing directory')
            await host.setCwd(input.taskId, target.path, input.sessionId)
            return { cwd: target.path }
          }
          if (name === 'glob' || name === 'grep') {
            const controller = new AbortController()
            const signal = AbortSignal.any([input.signal, controller.signal])
            const done = Promise.withResolvers<void>()
            const search = { projectId: input.projectId, sessionId: input.sessionId, controller, done: done.promise }
            searches.add(search)
            try {
              return await searchWorkspace(
                name,
                { pattern: args.pattern, ...(args.path !== undefined ? { path: args.path } : {}), ...(name === 'grep' && args.include !== undefined ? { include: args.include } : {}) },
                base,
                target,
                (path) => resolve(input.projectId, base, path, host.grantIds?.(input.taskId, input.sessionId)),
                (child) => {
                  signal.throwIfAborted()
                  if (!input.authorized()) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Calling task file access is revoked')
                  check(input.projectId, child, host.grantIds?.(input.taskId, input.sessionId))
                },
                signal,
                outputs && !input.nested
                  ? (fileName, content) =>
                      outputs.save(
                        input.projectId,
                        target,
                        fileName,
                        content,
                        () => {
                          signal.throwIfAborted()
                          guard()
                        },
                        host.grantIds?.(input.taskId, input.sessionId),
                      )
                  : undefined,
              )
            } finally {
              searches.delete(search)
              done.resolve()
            }
          }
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
          let content = name === 'write' ? args.content : ''
          let replacements = 0
          if (name === 'edit') {
            const original = decodeWorkspaceText(before!.bytes, target.path)
            const normalized = original.replaceAll('\r\n', '\n')
            const oldString = args.old_string.replaceAll('\r\n', '\n')
            const newString = args.new_string.replaceAll('\r\n', '\n')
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
    glob: 'Find workspace files with a ripgrep glob, including hidden/ignored files and excluding VCS metadata and traversed symlinks. A basename pattern matches at any depth. Results are ordered by modification time, oldest first. Shows 100 paths; scripts receive all paths. Larger direct results provide a file for read/grep.',
    grep: 'Search workspace files using ripgrep regular expressions and an optional positive include glob. Respects hidden/ignore rules unless overridden by include or an explicit file path. Shows 250 line previews; scripts receive all matches. Larger direct results provide a file for read/grep. Read matched files before modifying them.',
    working_directory: 'Get or change this Session working directory to an authorized existing directory. Relative paths use the current cwd. Changing cwd never expands directory permissions.',
  }
  const outputSchemas = {
    read: WorkspaceReadResultSchema,
    read_image: WorkspaceImageResultSchema,
    write: WorkspaceMutationResultSchema,
    edit: WorkspaceMutationResultSchema,
    working_directory: WorkspaceDirectoryResultSchema,
    glob: WorkspaceSearchValueSchema,
    grep: WorkspaceSearchValueSchema,
  } satisfies Record<WorkspaceToolName, import('typebox').TSchema>
  const dispose = (Object.keys(workspaceToolSchemas) as WorkspaceToolName[]).map((name) => {
    const tool: ToolDefinition = {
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
        return context.workspace.authorize(...([name, args] as WorkspaceCall))
      },
      ...(name === 'write' || name === 'edit'
        ? { approval: (_args: unknown, context: import('../../execution/tools/tool-registry.ts').ToolContext): OperationApprovalScope => context.workspace!.approval() }
        : {}),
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
          return [{ type: 'text', text: JSON.stringify(value) }]
        },
        presentation: (_args, value) => ({ renderer: 'general:workspace', data: value }),
      },
      execute: (_args, context) => context.workspace!.execute(),
    }
    if (name !== 'glob' && name !== 'grep') return registry.register(tool)
    return registry.register(
      defineTool({
        ...tool,
        parameters: workspaceToolSchemas[name],
        output: {
          schema: WorkspaceSearchValueSchema,
          render: (_args, value) => [{ type: 'text', text: formatWorkspaceSearch(value) }],
          presentation: (_args, value) => ({ renderer: 'general:workspace', data: projectWorkspaceSearch(value) }),
          record: (_args, _value, meta) => meta!.data,
        },
        // The workspace binding erases its operation type; dispatch validates it before these typed projections run.
        execute: async (_args, context): Promise<WorkspaceSearchValue> => (await context.workspace!.execute()) as WorkspaceSearchValue,
      }),
    )
  })
  return (): void => dispose.reverse().forEach((release) => release())
}
