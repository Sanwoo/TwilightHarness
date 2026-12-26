/**
 * Module: resources/workspace/workspace-tool-binding
 * Responsibility: per-call workspace tool authorization, mutation capture, execution and observation updates.
 * Boundary: delegates path authority to injected host/workspace checks; owns only one call's transient state.
 */
import type { BlobRef, JsonValue } from '@workspace/shared/common'
import type { ToolResult } from '@workspace/shared/capabilities'
import type { OperationApprovalScope } from '@workspace/shared/tasks'
import { type WorkspaceMutationResult, type WorkspaceReadResult, type WorkspaceSearchValue, type WorkspaceTarget } from '@workspace/shared/resources'
import { isAbsolute } from 'node:path'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { decodeWorkspaceText, missingFile, probeWorkspaceFile, readWorkspaceBytes, readWorkspaceWindow, workspaceLimits, workspaceVersion, writeWorkspaceAtomic } from './workspace-fs.ts'
import { workspaceFileSecurity } from './windows-file-security.ts'
import { searchWorkspace } from './workspace-search.ts'
import { checkWorkspaceToolTarget, imageTarget, readImageTarget, resolveWorkspaceToolTarget, workspaceCwd } from './workspace-tool-targets.ts'
import type { WorkspaceCall, WorkspaceSearchTask, WorkspaceToolContext } from './workspace-tool-context.ts'
import type { WorkspaceFiles, WorkspaceToolExecution } from './workspace-tools.ts'

type BindingInput = Parameters<WorkspaceFiles['bind']>[0]
type SearchBindingArgs = { pattern: string; path?: string | undefined; include?: string | undefined }
type ReadBindingArgs = { offset?: number | undefined; limit?: number | undefined }

interface BindingBefore {
  bytes: Buffer
  version: string
  mode: number
}

interface BindingState {
  invocation?: WorkspaceCall | undefined
  target?: WorkspaceTarget | undefined
  base: string
  before: BindingBefore | null
  beforeRef: BlobRef | null
  beforeText: boolean
  expected: string | null
  absence: boolean
  captured: boolean
  observedVersion: string | undefined
  mutation: WorkspaceMutationResult | undefined
  security: Awaited<ReturnType<typeof workspaceFileSecurity>>
}

const bindingGuard = (context: WorkspaceToolContext, input: BindingInput, state: BindingState): void => {
  const [name] = state.invocation!
  const target = state.target!
  input.signal.throwIfAborted()
  if (!input.authorized()) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Calling task file access is revoked')
  checkWorkspaceToolTarget(context, input.projectId, target, context.host.grantIds?.(input.taskId, input.sessionId))
  if (target.grantId === 'image-attachment' && name !== 'read_image')
    throw new ToolExecutionError('FS_READ_ONLY', 'Image attachments are immutable; read with read_image and copy bytes to a workspace file before editing')
  if (target.grantId === 'search-output' && name !== 'read' && name !== 'grep') throw new ToolExecutionError('FS_READ_ONLY', 'Search output is read-only; use read or grep on the exact output file')
  if (target.readOnly && name !== 'read' && name !== 'read_image' && name !== 'glob' && name !== 'grep' && name !== 'working_directory')
    throw new ToolExecutionError('FS_READ_ONLY', 'Plugin package roots are read-only; write files inside an authorized workspace directory instead')
  if ((name === 'write' || name === 'edit') && context.host.preset(input.taskId, input.sessionId) === 'read-only')
    throw new ToolExecutionError('FS_ACCESS_DENIED', 'The Session permission preset is read-only')
}

const observeBindingVersion = (context: WorkspaceToolContext, input: BindingInput, target: WorkspaceTarget, version: string | null): void => {
  let session = context.observations.get(input.sessionId)
  if (!session) context.observations.set(input.sessionId, (session = new Map()))
  session.set(target.path, version)
}

const bindingMutationVersion = (context: WorkspaceToolContext, input: BindingInput, state: BindingState): string | null => {
  const [name] = state.invocation!
  const target = state.target!
  const prior = context.observations.get(input.sessionId)?.get(target.path)
  const current = probeWorkspaceFile(target.path)
  if (name === 'edit' && prior === undefined) throw new ToolExecutionError('FS_NOT_OBSERVED', `cannot modify "${target.path}": file has not been read — read the file, then retry`)
  if (name === 'edit' && prior === null) throw new ToolExecutionError('FS_NOT_FOUND', `cannot edit "${target.path}": not found`)
  if (typeof prior === 'string' && (!current || workspaceVersion(current) !== prior))
    throw new ToolExecutionError('FS_STALE_VERSION', `cannot modify "${target.path}": file changed since it was read — re-read the file, then retry`)
  if (current && typeof prior !== 'string') throw new ToolExecutionError('FS_NOT_OBSERVED', `cannot modify "${target.path}": file has not been read — read the file, then retry`)
  if (current && !current.isFile()) throw new ToolExecutionError('FS_NOT_REGULAR_FILE', `cannot modify "${target.path}": not a regular file`)
  return prior ?? null
}

const authorizeBinding = async (context: WorkspaceToolContext, input: BindingInput, state: BindingState, call: WorkspaceCall): Promise<void> => {
  state.invocation = call
  const [name, args] = call
  const path = 'file_path' in args ? args.file_path : (args.path ?? '.')
  const current = workspaceCwd(context.host, input.projectId, input.taskId, input.sessionId)
  if (!current && !imageTarget(context.host, input.projectId, path) && !isAbsolute(path))
    throw new ToolExecutionError('FS_ACCESS_DENIED', 'Select and authorize a workspace directory in project settings first')
  state.base = current ?? ''
  state.target = resolveWorkspaceToolTarget(context, input.projectId, state.base, path, context.host.grantIds?.(input.taskId, input.sessionId))
  bindingGuard(context, input, state)
  if (name === 'write' || name === 'edit') bindingMutationVersion(context, input, state)
  if (name === 'read_image' && !input.model()?.input.includes('image'))
    throw new ToolExecutionError('MODEL_IMAGE_UNSUPPORTED', `Model "${input.model()?.id ?? 'unknown'}" does not declare image input; switch to an image-capable model to read images`)
  if (state.base && !context.host.cwd(input.taskId, input.sessionId)) await context.host.setCwd(input.taskId, state.base, input.sessionId)
}

const bindingApproval = (input: BindingInput, state: BindingState): OperationApprovalScope => ({
  operation: state.invocation![0] === 'write' ? '创建或替换工作区文件' : '字面编辑工作区文件',
  target: state.target!.path,
  scope: `Session ${input.sessionId}; directory grant ${state.target!.grantId}`,
  permissions: ['file:write'],
  reason: '用户审批仅允许本次调用修改此实际目标；仍须通过观察版本核验。',
})

const bindingArtifacts = (state: BindingState): BlobRef[] =>
  state.mutation ? [...(state.mutation.before ? [state.mutation.before] : []), state.mutation.after] : state.beforeRef ? [state.beforeRef] : []

const captureBindingBefore = async (context: WorkspaceToolContext, input: BindingInput, state: BindingState): Promise<void> => {
  const [name] = state.invocation!
  bindingGuard(context, input, state)
  if (name !== 'write' && name !== 'edit') return
  state.expected = bindingMutationVersion(context, input, state)
  if (state.expected !== null) {
    const target = state.target!
    state.before = readWorkspaceBytes(target, () => bindingGuard(context, input, state))
    if (state.before.version !== state.expected) throw new ToolExecutionError('FS_STALE_VERSION', 'File changed before capture — re-read the file, then retry')
    try {
      decodeWorkspaceText(state.before.bytes, target.path)
    } catch (error: unknown) {
      if (!(error instanceof ToolExecutionError) || error.code !== 'FS_NOT_TEXT') throw error
      state.beforeText = false
    }
    // The tool broker awaits this stage before entering the body; the receipt references these immutable bytes.
    state.beforeRef = context.host.artifact(input.projectId, state.before.bytes)
  }
  state.security = state.expected !== null ? await workspaceFileSecurity() : undefined
  state.captured = true
}

const executeWorkingDirectory = async (context: WorkspaceToolContext, input: BindingInput, state: BindingState): Promise<JsonValue> => {
  const target = state.target!
  if (!probeWorkspaceFile(target.path)?.isDirectory()) throw new ToolExecutionError('FS_NOT_DIRECTORY', 'Working directory must be an authorized existing directory')
  await context.host.setCwd(input.taskId, target.path, input.sessionId)
  return { cwd: target.path }
}

const executeSearchBinding = async (context: WorkspaceToolContext, input: BindingInput, state: BindingState, name: 'glob' | 'grep', args: SearchBindingArgs): Promise<WorkspaceSearchValue> => {
  const base = state.base
  const target = state.target!
  const outputs = context.outputs
  const controller = new AbortController()
  const signal = AbortSignal.any([input.signal, controller.signal])
  const done = Promise.withResolvers<void>()
  const search: WorkspaceSearchTask = { projectId: input.projectId, sessionId: input.sessionId, controller, done: done.promise }
  context.searches.add(search)
  try {
    return await searchWorkspace(
      name,
      { pattern: args.pattern, ...(args.path !== undefined ? { path: args.path } : {}), ...(name === 'grep' && args.include !== undefined ? { include: args.include } : {}) },
      base,
      target,
      (path) => resolveWorkspaceToolTarget(context, input.projectId, base, path, context.host.grantIds?.(input.taskId, input.sessionId)),
      (child) => {
        signal.throwIfAborted()
        if (!input.authorized()) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Calling task file access is revoked')
        checkWorkspaceToolTarget(context, input.projectId, child, context.host.grantIds?.(input.taskId, input.sessionId))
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
                bindingGuard(context, input, state)
              },
              context.host.grantIds?.(input.taskId, input.sessionId),
            )
        : undefined,
    )
  } finally {
    context.searches.delete(search)
    done.resolve()
  }
}

const executeReadBinding = async (context: WorkspaceToolContext, input: BindingInput, state: BindingState, name: 'read' | 'read_image', args: ReadBindingArgs): Promise<JsonValue> => {
  const target = state.target!
  if (target.grantId !== 'image-attachment' && !probeWorkspaceFile(target.path)) {
    state.absence = true
    throw new ToolExecutionError('FS_NOT_FOUND', `cannot read "${target.path}": not found`)
  }
  try {
    if (name === 'read') {
      const result: WorkspaceReadResult = await readWorkspaceWindow(target, args.offset ?? 1, args.limit ?? workspaceLimits.readLines, () => bindingGuard(context, input, state), input.signal)
      state.observedVersion = result.version
      return result
    }
    const read = readImageTarget(context, input.projectId, target)
    const ref = context.host.attachment(input.projectId, target.path)?.ref ?? (await context.host.saveImage(input.projectId, target, read.bytes, read.mediaType))
    bindingGuard(context, input, state)
    state.observedVersion = read.version
    return { target, version: read.version, image: ref }
  } catch (error: unknown) {
    if (missingFile(error)) {
      state.absence = true
      throw new ToolExecutionError('FS_NOT_FOUND', `cannot read "${target.path}": not found`)
    }
    throw error
  }
}

const executeMutationBinding = async (context: WorkspaceToolContext, input: BindingInput, state: BindingState, call: WorkspaceCall): Promise<JsonValue> => {
  const [name, args] = call
  if (!state.captured) throw new ToolExecutionError('FS_PREPARE_REQUIRED', 'Mutation requires the awaited beforeExecute stage')
  const target = state.target!
  let content = name === 'write' ? args.content : ''
  let replacements = 0
  if (name === 'edit') {
    const original = decodeWorkspaceText(state.before!.bytes, target.path)
    const normalized = original.replaceAll('\r\n', '\n')
    const oldString = args.old_string.replaceAll('\r\n', '\n')
    const newString = args.new_string.replaceAll('\r\n', '\n')
    if (oldString === newString) throw new ToolExecutionError('FS_EDIT_NOT_FOUND', 'old_string and new_string must differ')
    const parts = normalized.split(oldString)
    replacements = parts.length - 1
    if (!replacements) throw new ToolExecutionError('FS_EDIT_NOT_FOUND', `old_string was not found in "${target.path}"`)
    if (!args.replace_all && replacements > 1) throw new ToolExecutionError('FS_AMBIGUOUS_EDIT', `old_string matched ${replacements} times; provide a unique old_string or set replace_all to true`)
    if (Buffer.byteLength(normalized) + replacements * (Buffer.byteLength(newString) - Buffer.byteLength(oldString)) > workspaceLimits.fileBytes)
      throw new ToolExecutionError('FS_SIZE_LIMIT', `Edited content exceeds ${workspaceLimits.fileBytes} bytes`)
    const edited = parts.join(newString)
    const sample = original.slice(0, 4096)
    const crlf = sample.split('\r\n').length - 1
    content = crlf > sample.split('\n').length - 1 - crlf ? edited.replaceAll('\n', '\r\n') : edited
  }
  const bytes = Buffer.from(content, 'utf8')
  const version = writeWorkspaceAtomic(target, bytes, state.expected, state.before?.mode, () => bindingGuard(context, input, state), state.security)
  state.mutation = {
    target,
    operation: name === 'edit' ? 'edit' : state.before ? 'update' : 'create',
    beforeVersion: state.expected,
    version,
    before: state.beforeRef,
    beforeText: state.beforeText,
    after: context.host.artifact(input.projectId, bytes),
    replacements,
  }
  return state.mutation
}

const executeBinding = async (context: WorkspaceToolContext, input: BindingInput, state: BindingState): Promise<JsonValue> => {
  const call = state.invocation!
  const [name, args] = call
  bindingGuard(context, input, state)
  if (name === 'working_directory') return executeWorkingDirectory(context, input, state)
  if (name === 'glob' || name === 'grep') return executeSearchBinding(context, input, state, name, { pattern: args.pattern, path: args.path, include: name === 'grep' ? args.include : undefined })
  if (name === 'read' || name === 'read_image')
    return executeReadBinding(context, input, state, name, { offset: name === 'read' ? args.offset : undefined, limit: name === 'read' ? args.limit : undefined })
  return executeMutationBinding(context, input, state, call)
}

const afterExecuteBinding = (context: WorkspaceToolContext, input: BindingInput, state: BindingState, result: ToolResult): void => {
  if (state.absence) observeBindingVersion(context, input, state.target!, null)
  if (result.error) return
  if (state.observedVersion) observeBindingVersion(context, input, state.target!, state.observedVersion)
  if (state.mutation) observeBindingVersion(context, input, state.target!, state.mutation.version)
}

/** Create a call-bound workspace tool execution that rechecks authority and observation freshness on every phase. */
export const createWorkspaceBinding = (context: WorkspaceToolContext, input: BindingInput): WorkspaceToolExecution => {
  const state: BindingState = {
    invocation: undefined,
    target: undefined,
    base: '',
    before: null,
    beforeRef: null,
    beforeText: true,
    expected: null,
    absence: false,
    captured: false,
    observedVersion: undefined,
    mutation: undefined,
    security: undefined,
  }
  return {
    artifacts: () => bindingArtifacts(state),
    authorize: async (...call): Promise<void> => authorizeBinding(context, input, state, call),
    approval: (): OperationApprovalScope => bindingApproval(input, state),
    mutationTarget: () => (state.captured ? state.target! : undefined),
    beforeExecute: async (): Promise<void> => captureBindingBefore(context, input, state),
    execute: async (): Promise<JsonValue> => executeBinding(context, input, state),
    afterExecute: async (result): Promise<void> => afterExecuteBinding(context, input, state, result),
  }
}
