import { Type, type Static } from 'typebox'
import { LocalId, Revision } from '../common/identity.js'
import { ScopeInput, type IpcMethod, type IpcMethodsBridge } from '../common/ipc-contract.js'

import { BlobRefSchema } from '../common/blob.js'
import { ChildAddressSchema } from '../tasks/delegation.js'
import { PiModeSchema } from '../tasks/pi-agent-contract.js'

const exact = { additionalProperties: false }
const ForkSelectionSchema = Type.Object(
  { taskId: LocalId, taskVersion: Revision, attempt: Revision, atSeq: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })), child: Type.Optional(ChildAddressSchema) },
  exact,
)
export const SessionSortSchema = Type.Union([Type.Literal('recent'), Type.Literal('manual')])
export type SessionSort = Static<typeof SessionSortSchema>
/** Per-project sort overrides; projects without an entry inherit the directory's default sort. */
export const SessionProjectSortsSchema = Type.Record(LocalId, SessionSortSchema)
export type SessionProjectSorts = Static<typeof SessionProjectSortsSchema>
export const SessionSourceSchema = Type.Object(
  {
    requestId: LocalId,
    conversationId: LocalId,
    taskId: LocalId,
    version: Revision,
    attempt: Revision,
    boundary: Type.Optional(Revision),
    revision: Type.Optional(Revision),
    seed: Type.Optional(BlobRefSchema),
    selection: Type.Optional(ForkSelectionSchema),
    mode: Type.Optional(PiModeSchema),
  },
  exact,
)
const DeleteArtifactSchema = Type.Object({ projectId: LocalId, ref: BlobRefSchema }, exact)
export const SessionMetadataSchema = Type.Object(
  {
    id: LocalId,
    projectId: LocalId,
    rootTaskId: LocalId,
    title: Type.String({ minLength: 1, maxLength: 80 }),
    titleSource: Type.Union([Type.Literal('default'), Type.Literal('manual')]),
    pinned: Type.Boolean(),
    archived: Type.Boolean(),
    order: Revision,
    updatedAt: Revision,
    observed: Type.String({ maxLength: 200 }),
    seen: Type.String({ maxLength: 200 }),
    deleting: Type.Optional(Type.Literal(true)),
    deleteArtifacts: Type.Optional(Type.Array(DeleteArtifactSchema, { maxItems: 50000 })),
    source: Type.Optional(SessionSourceSchema),
  },
  exact,
)
export type SessionMetadata = Static<typeof SessionMetadataSchema>
export const SessionCatalogSchema = Type.Object(
  { revision: Revision, sort: SessionSortSchema, projectSorts: Type.Optional(SessionProjectSortsSchema), entries: Type.Array(SessionMetadataSchema) },
  exact,
)
export type SessionCatalog = Static<typeof SessionCatalogSchema>
export const SessionEntrySchema = Type.Object(
  {
    ...SessionMetadataSchema.properties,
    taskId: LocalId,
    taskVersion: Revision,
    local: Type.Boolean(),
    draft: Type.Boolean(),
    blank: Type.Boolean(),
    status: Type.String({ maxLength: 100 }),
    completion: Type.String({ maxLength: 200 }),
    unread: Type.Boolean(),
    needsAttention: Type.Boolean(),
  },
  exact,
)
export type SessionEntry = Static<typeof SessionEntrySchema>
export const SessionDirectorySchema = Type.Object(
  {
    revision: Revision,
    sort: SessionSortSchema,
    projectSorts: Type.Optional(SessionProjectSortsSchema),
    entries: Type.Array(SessionEntrySchema),
  },
  exact,
)
export type SessionDirectory = Static<typeof SessionDirectorySchema>
export const SessionActionSchema = Type.Union([
  Type.Object({ kind: Type.Literal('rename'), id: LocalId, title: Type.String({ minLength: 1, maxLength: 80 }) }, exact),
  Type.Object({ kind: Type.Literal('pin'), id: LocalId, value: Type.Boolean() }, exact),
  Type.Object({ kind: Type.Literal('archive'), id: LocalId, value: Type.Boolean() }, exact),
  Type.Object({ kind: Type.Literal('delete'), id: LocalId }, exact),
  Type.Object({ kind: Type.Literal('move'), id: LocalId, direction: Type.Union([Type.Literal('up'), Type.Literal('down')]) }, exact),
  Type.Object({ kind: Type.Literal('seen'), id: LocalId, completion: Type.String({ maxLength: 200 }) }, exact),
  Type.Object({ kind: Type.Literal('sort'), projectId: LocalId, value: SessionSortSchema }, exact),
])
export type SessionAction = Static<typeof SessionActionSchema>
export const ManageSessionInput = Type.Object({ ...ScopeInput.properties, revision: Revision, action: SessionActionSchema }, exact)
export type ManageSessionRequest = Static<typeof ManageSessionInput>
export const CreateSessionInput = Type.Object({ ...ScopeInput.properties, projectId: LocalId, sessionId: Type.Optional(LocalId) }, exact)
export type CreateSessionRequest = Static<typeof CreateSessionInput>
export const ForkSessionInput = Type.Object({ ...ScopeInput.properties, projectId: LocalId, conversationId: LocalId, ...ForkSelectionSchema.properties, requestId: LocalId }, exact)
export type ForkSessionRequest = Static<typeof ForkSessionInput>
export const SessionSearchInput = Type.Object({ ...ScopeInput.properties, query: Type.String({ minLength: 1, maxLength: 500 }), range: Type.Optional(Type.Enum(['active', 'archived', 'all'])) }, exact)
export type SessionSearchRequest = Static<typeof SessionSearchInput>
export const SessionSearchSchema = Type.Object(
  {
    ...ScopeInput.properties,
    query: Type.String({ maxLength: 500 }),
    results: Type.Array(Type.Object({ id: LocalId, projectId: LocalId, taskId: LocalId, snippet: Type.String({ maxLength: 240 }) }, exact), { maxItems: 20 }),
    hasMore: Type.Boolean(),
    unavailable: Revision,
  },
  exact,
)
export type SessionSearchResult = Static<typeof SessionSearchSchema>
export const SessionListInput = ScopeInput
export type SessionListRequest = Static<typeof SessionListInput>

export const sessionMethods = {
  listSessions: { channel: 'sessions:list', input: SessionListInput, output: SessionDirectorySchema },
  createSession: { channel: 'sessions:create', input: CreateSessionInput, output: SessionEntrySchema },
  manageSession: { channel: 'sessions:manage', input: ManageSessionInput, output: SessionDirectorySchema },
  forkSession: { channel: 'sessions:fork', input: ForkSessionInput, output: SessionEntrySchema },
  searchSessions: { channel: 'sessions:search', input: SessionSearchInput, output: SessionSearchSchema },
} as const satisfies Record<string, IpcMethod>
export type SessionBridge = IpcMethodsBridge<typeof sessionMethods>

/** Keep pinned groups stable and apply the selected ordering inside each project. */
export const sortSessions = <T extends SessionMetadata>(entries: T[], sort: SessionSort): T[] =>
  entries.toSorted((a, b): number => Number(b.pinned) - Number(a.pinned) || (sort === 'recent' ? b.updatedAt - a.updatedAt : a.order - b.order) || a.id.localeCompare(b.id))

/** Read one project's ordering while older catalogs fall back to their single default sort. */
export const sessionSortFor = (directory: Pick<SessionDirectory, 'sort' | 'projectSorts'> | undefined, projectId: string): SessionSort =>
  directory?.projectSorts?.[projectId] ?? directory?.sort ?? 'recent'

/** Sort each project's rows with its own mode while preserving first-seen project group order. */
export const sortSessionsByProject = <T extends SessionMetadata>(entries: T[], sortForProject: (projectId: string) => SessionSort): T[] => {
  const groups = entries.reduce((byProject, entry) => {
    const rows = byProject.get(entry.projectId)
    if (rows) rows.push(entry)
    else byProject.set(entry.projectId, [entry])
    return byProject
  }, new Map<string, T[]>())
  return [...groups.entries()].flatMap(([projectId, rows]) => sortSessions(rows, sortForProject(projectId)))
}
