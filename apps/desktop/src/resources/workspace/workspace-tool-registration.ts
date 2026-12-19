/**
 * Module: resources/workspace/workspace-tool-registration
 * Responsibility: declare workspace tool definitions, output presentation and search tool specialization.
 * Boundary: registers definitions through the injected registry; execution authority stays in call bindings.
 */
import { type JsonValue, parseDto } from '@workspace/shared/common'
import type { ToolContent } from '@workspace/shared/capabilities'
import type { OperationApprovalScope } from '@workspace/shared/tasks'
import {
  type WorkspaceSearchValue,
  type WorkspaceToolName,
  WorkspaceDirectoryResultSchema,
  WorkspaceImageResultSchema,
  WorkspaceMutationResultSchema,
  WorkspaceReadResultSchema,
  WorkspaceSearchValueSchema,
  formatWorkspaceRead,
  workspaceToolSchemas,
} from '@workspace/shared/resources'
import { ToolExecutionError, defineTool, type ToolContext, type ToolDefinition, type ToolRegistry } from '../../execution/tools/tool-registry.ts'
import type { WorkspaceCall } from './workspace-tool-context.ts'
import { formatWorkspaceSearch, projectWorkspaceSearch } from './workspace-search-presentation.ts'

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

const renderWorkspaceToolOutput = (name: WorkspaceToolName, value: JsonValue): ToolContent => {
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
}

const createWorkspaceToolDefinition = (name: WorkspaceToolName): ToolDefinition => ({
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
  ...(name === 'write' || name === 'edit' ? { approval: (_args: unknown, context: ToolContext): OperationApprovalScope => context.workspace!.approval() } : {}),
  output: {
    schema: outputSchemas[name],
    render: (_args, value) => renderWorkspaceToolOutput(name, value),
    presentation: (_args, value) => ({ renderer: 'general:workspace', data: value }),
  },
  execute: (_args, context) => context.workspace!.execute(),
})

const registerWorkspaceTool = (registry: Pick<ToolRegistry, 'register'>, name: WorkspaceToolName): (() => void) => {
  const tool = createWorkspaceToolDefinition(name)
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
}

/** Register all workspace tools and return a disposer that removes them in reverse order. */
export const registerWorkspaceTools = (registry: Pick<ToolRegistry, 'register'>): (() => void) => {
  const dispose = (Object.keys(workspaceToolSchemas) as WorkspaceToolName[]).map((name) => registerWorkspaceTool(registry, name))
  return (): void => dispose.reverse().forEach((release) => release())
}
