import type { IpcBridge } from '../common/ipc-contract.js'
import { Type, type Static } from 'typebox'
import { LocalId, Revision, ScopeInput } from '../common/local.js'
import { BlobRefSchema } from '../tasks/task.js'
import { ChildAddressSchema } from '../tasks/delegation.js'
import { PiModeSchema } from '../tasks/pi.js'

const exact = { additionalProperties: false }
const ForkSelectionSchema = Type.Object(
  { taskId: LocalId, taskVersion: Revision, attempt: Revision, atSeq: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })), child: Type.Optional(ChildAddressSchema) },
  exact,
)
export const SessionSortSchema = Type.Union([Type.Literal('recent'), Type.Literal('manual')])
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
    source: Type.Optional(SessionSourceSchema),
  },
  exact,
)
export type SessionMetadata = Static<typeof SessionMetadataSchema>
export const SessionCatalogSchema = Type.Object({ revision: Revision, sort: SessionSortSchema, entries: Type.Array(SessionMetadataSchema) }, exact)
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
    entries: Type.Array(SessionEntrySchema),
  },
  exact,
)
export type SessionDirectory = Static<typeof SessionDirectorySchema>
export const SessionActionSchema = Type.Union([
  Type.Object({ kind: Type.Literal('rename'), id: LocalId, title: Type.String({ minLength: 1, maxLength: 80 }) }, exact),
  Type.Object({ kind: Type.Literal('pin'), id: LocalId, value: Type.Boolean() }, exact),
  Type.Object({ kind: Type.Literal('archive'), id: LocalId, value: Type.Boolean() }, exact),
  Type.Object({ kind: Type.Literal('move'), id: LocalId, direction: Type.Union([Type.Literal('up'), Type.Literal('down')]) }, exact),
  Type.Object({ kind: Type.Literal('seen'), id: LocalId, completion: Type.String({ maxLength: 200 }) }, exact),
  Type.Object({ kind: Type.Literal('sort'), value: SessionSortSchema }, exact),
])
export type SessionAction = Static<typeof SessionActionSchema>
export const ManageSessionInput = Type.Object({ ...ScopeInput.properties, revision: Revision, action: SessionActionSchema }, exact)
export type ManageSessionRequest = Static<typeof ManageSessionInput>
export const CreateSessionInput = Type.Object({ ...ScopeInput.properties, projectId: LocalId, sessionId: Type.Optional(LocalId) }, exact)
export type CreateSessionRequest = Static<typeof CreateSessionInput>
export const ForkSessionInput = Type.Object({ ...ScopeInput.properties, projectId: LocalId, conversationId: LocalId, ...ForkSelectionSchema.properties, requestId: LocalId }, exact)
export type ForkSessionRequest = Static<typeof ForkSessionInput>
export const SessionSearchInput = Type.Object({ ...ScopeInput.properties, query: Type.String({ minLength: 1, maxLength: 500 }) }, exact)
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
export const sessionInputs = {
  listSessions: SessionListInput,
  createSession: CreateSessionInput,
  manageSession: ManageSessionInput,
  forkSession: ForkSessionInput,
  searchSessions: SessionSearchInput,
} as const
export const sessionOutputs = {
  listSessions: SessionDirectorySchema,
  createSession: SessionEntrySchema,
  manageSession: SessionDirectorySchema,
  forkSession: SessionEntrySchema,
  searchSessions: SessionSearchSchema,
} as const
export const sessionMethodChannels = {
  listSessions: 'sessions:list',
  createSession: 'sessions:create',
  manageSession: 'sessions:manage',
  forkSession: 'sessions:fork',
  searchSessions: 'sessions:search',
} as const satisfies Record<keyof typeof sessionInputs, string>
export const sessionChannels = {
  list: sessionMethodChannels.listSessions,
  create: sessionMethodChannels.createSession,
  manage: sessionMethodChannels.manageSession,
  fork: sessionMethodChannels.forkSession,
  search: sessionMethodChannels.searchSessions,
} as const

export type SessionBridge = IpcBridge<typeof sessionInputs, typeof sessionOutputs>

/** Keep pinned groups stable and apply the selected ordering inside each project. */
export const sortSessions = <T extends SessionMetadata>(entries: T[], sort: SessionCatalog['sort']): T[] =>
  entries.toSorted((a, b): number => Number(b.pinned) - Number(a.pinned) || (sort === 'recent' ? b.updatedAt - a.updatedAt : a.order - b.order) || a.id.localeCompare(b.id))
