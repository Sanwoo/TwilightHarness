import { Type, type Static } from 'typebox'
import { LocalId } from '../common/local.js'
import { BlobRefSchema } from '../tasks/task.js'
import { ImageAttachmentRefSchema } from '../common/tools.js'

const exact = { additionalProperties: false }
const path = Type.String({ minLength: 1, maxLength: 32768 })
const version = Type.String({ minLength: 1, maxLength: 256 })
const count = Type.Integer({ minimum: 0 })
export const workspaceToolSchemas = {
  read: Type.Object({ file_path: path, offset: Type.Optional(Type.Integer({ minimum: 1 })), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 2000 })) }, exact),
  read_image: Type.Object({ file_path: path }, exact),
  write: Type.Object({ file_path: path, content: Type.String({ maxLength: 10000000 }) }, exact),
  edit: Type.Object(
    { file_path: path, old_string: Type.String({ minLength: 1, maxLength: 10000000 }), new_string: Type.String({ maxLength: 10000000 }), replace_all: Type.Optional(Type.Boolean()) },
    exact,
  ),
  glob: Type.Object({ pattern: Type.String({ minLength: 1, maxLength: 1000 }), path: Type.Optional(path) }, exact),
  grep: Type.Object({ pattern: Type.String({ minLength: 1, maxLength: 1000 }), path: Type.Optional(path), include: Type.Optional(Type.String({ maxLength: 1000 })) }, exact),
  working_directory: Type.Object({ path: Type.Optional(path) }, exact),
} as const
export type WorkspaceToolName = keyof typeof workspaceToolSchemas

/** A main-issued target identity. A resource request sends only its ID, never this path. */
export const WorkspaceTargetSchema = Type.Object({ id: LocalId, grantId: LocalId, path, displayPath: path }, exact)
export type WorkspaceTarget = Static<typeof WorkspaceTargetSchema>
export const WorkspaceReadResultSchema = Type.Object(
  {
    target: WorkspaceTargetSchema,
    version,
    offset: Type.Integer({ minimum: 1 }),
    lines: Type.Array(Type.Object({ number: Type.Integer({ minimum: 1 }), text: Type.String({ maxLength: 2100 }) }, exact), { maxItems: 2000 }),
    totalLines: count,
    truncatedByBytes: Type.Boolean(),
    truncatedLines: Type.Boolean(),
    next: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
  },
  exact,
)
export type WorkspaceReadResult = Static<typeof WorkspaceReadResultSchema>
export const WorkspaceMutationResultSchema = Type.Object(
  {
    target: WorkspaceTargetSchema,
    operation: Type.Enum(['create', 'update', 'edit']),
    beforeVersion: Type.Union([version, Type.Null()]),
    version,
    before: Type.Union([BlobRefSchema, Type.Null()]),
    beforeText: Type.Boolean(),
    after: BlobRefSchema,
    replacements: count,
  },
  exact,
)
export type WorkspaceMutationResult = Static<typeof WorkspaceMutationResultSchema>
export const WorkspaceImageResultSchema = Type.Object({ target: WorkspaceTargetSchema, version, image: ImageAttachmentRefSchema }, exact)
export const WorkspaceSearchResultSchema = Type.Object(
  {
    cwd: path,
    root: path,
    files: Type.Array(Type.Object({ path, target: WorkspaceTargetSchema }, exact), { maxItems: 100 }),
    matches: Type.Array(Type.Object({ path, target: WorkspaceTargetSchema, line: Type.Integer({ minimum: 1 }), text: Type.String({ maxLength: 2100 }), truncated: Type.Boolean() }, exact), {
      maxItems: 250,
    }),
    total: count,
    limit: count,
    truncated: Type.Boolean(),
    incomplete: Type.Boolean(),
    skipped: count,
    visited: count,
    limits: Type.Array(Type.String({ maxLength: 200 })),
  },
  exact,
)
export type WorkspaceSearchResult = Static<typeof WorkspaceSearchResultSchema>
export const WorkspaceDirectoryResultSchema = Type.Object({ cwd: path }, exact)
export const WorkspaceToolResultSchema = Type.Union([WorkspaceReadResultSchema, WorkspaceMutationResultSchema, WorkspaceImageResultSchema, WorkspaceSearchResultSchema, WorkspaceDirectoryResultSchema])

export const formatWorkspaceRead = (value: WorkspaceReadResult): string => {
  const end = value.lines.at(-1)?.number ?? Math.max(0, value.offset - 1)
  const footer = value.truncatedByBytes
    ? `(Output capped. Showing lines ${value.offset}-${end}. Use offset=${end + 1} to continue.)`
    : value.next !== null
      ? `(Showing lines ${value.offset}-${end} of ${value.totalLines}. Use offset=${value.next} to continue.)`
      : `(End of file - total ${value.totalLines} lines)`
  return `<path>${value.target.path}</path>\n<type>file</type>\n<content>\n${value.lines.length ? `${value.lines.map((line) => `${line.number}: ${line.text}`).join('\n')}\n\n` : ''}${footer}\n</content>`
}
