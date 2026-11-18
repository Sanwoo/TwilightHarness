import { Type, type Static } from 'typebox'
import { LocalId, Revision } from '../common/identity.js'

const exact = { additionalProperties: false }
/** Only the turn identity is durable; paths, contents and comparisons belong to the live Host. */
export const WorkspaceChangesIndexSchema = Type.Object({ sessionId: LocalId, turnId: LocalId }, exact)
export type WorkspaceChangesIndex = Static<typeof WorkspaceChangesIndexSchema>
export const WorkspaceChangesEventSchema = Type.Object({ namespace: Type.Literal('harness.workspace'), type: Type.Literal('workspace/changes'), ...WorkspaceChangesIndexSchema.properties }, exact)
export const WorkspaceChangedFileSchema = Type.Object(
  {
    path: Type.String({ maxLength: 32768 }),
    change: Type.Enum(['added', 'modified', 'deleted']),
    added: Revision,
    deleted: Revision,
    beforeBytes: Type.Union([Revision, Type.Null()]),
    afterBytes: Type.Union([Revision, Type.Null()]),
    reason: Type.Optional(Type.String({ maxLength: 2000 })),
  },
  exact,
)
export type WorkspaceChangedFile = Static<typeof WorkspaceChangedFileSchema>
export const WorkspaceChangesSummarySchema = Type.Object(
  {
    ...WorkspaceChangesIndexSchema.properties,
    cwd: Type.Union([Type.String({ maxLength: 32768 }), Type.Null()]),
    coverage: Type.Enum(['git', 'file-tools', 'unavailable']),
    reason: Type.String({ maxLength: 2000 }),
    files: Type.Array(WorkspaceChangedFileSchema, { maxItems: 500 }),
    total: Revision,
    added: Revision,
    deleted: Revision,
  },
  exact,
)
export type WorkspaceChangesSummary = Static<typeof WorkspaceChangesSummarySchema>
export const WorkspaceFileDiffSchema = Type.Object(
  {
    file: WorkspaceChangedFileSchema,
    kind: Type.Enum(['text', 'binary', 'oversized', 'unavailable']),
    diff: Type.String({ maxLength: 8 * 1024 * 1024 }),
    coarse: Type.Boolean(),
    reason: Type.String({ maxLength: 2000 }),
  },
  exact,
)
export type WorkspaceFileDiff = Static<typeof WorkspaceFileDiffSchema>
