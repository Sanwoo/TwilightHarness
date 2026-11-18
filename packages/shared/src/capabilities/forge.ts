import { Type, type Static } from 'typebox'
import type { IpcMethod, IpcMethodsBridge } from '../common/ipc-contract.js'
import { LocalId, Revision } from '../common/identity.js'
import { ScopeInput } from '../common/ipc-contract.js'

const exact = { additionalProperties: false }
export const ForgeRepositorySchema = Type.Object(
  {
    host: Type.String({ pattern: '^[a-z0-9.-]+(?::[0-9]+)?$', maxLength: 253 }),
    owner: Type.String({ pattern: '^[a-zA-Z0-9_-]+$', maxLength: 100 }),
    name: Type.String({ pattern: '^[a-zA-Z0-9_.-]+$', maxLength: 100 }),
  },
  exact,
)
export type ForgeRepository = Static<typeof ForgeRepositorySchema>
export const ForgeReferenceSchema = Type.Object({ ...ForgeRepositorySchema.properties, number: Type.Integer({ minimum: 1, maximum: 2147483647 }) }, exact)
export type ForgeReference = Static<typeof ForgeReferenceSchema>
export const ForgeShaSchema = Type.String({ pattern: '^(?:[a-f0-9]{40}|[a-f0-9]{64})$' })
export const ForgeMethodSchema = Type.Enum(['squash', 'merge', 'rebase'])
export type ForgeMethod = Static<typeof ForgeMethodSchema>
export const ForgeFailureSchema = Type.Object(
  {
    code: Type.Enum(['cli-missing', 'unauthenticated', 'host-unconfigured', 'unsupported', 'no-pr', 'rate-limited', 'not-found', 'too-large', 'binary', 'stale', 'denied', 'unavailable']),
    message: Type.String({ maxLength: 1000 }),
  },
  exact,
)
export type ForgeFailure = Static<typeof ForgeFailureSchema>
export const ForgeBindingSchema = Type.Object({ id: LocalId, at: Revision, ref: Type.Union([ForgeReferenceSchema, Type.Null()]) }, exact)
export type ForgeBinding = Static<typeof ForgeBindingSchema>
export const ForgeActionFactSchema = Type.Object(
  {
    id: LocalId,
    bindingId: LocalId,
    ref: ForgeReferenceSchema,
    action: Type.Enum(['ready', 'merge']),
    headSha: ForgeShaSchema,
    method: Type.Optional(ForgeMethodSchema),
    at: Revision,
    outcome: Type.Enum(['pending', 'succeeded', 'failed', 'unknown', 'stale', 'denied']),
    message: Type.String({ maxLength: 1000 }),
    finishedAt: Type.Optional(Revision),
  },
  exact,
)
export const ForgeEventSchema = Type.Union([
  Type.Object({ namespace: Type.Literal('harness.forge'), type: Type.Enum(['pr/bound', 'pr/unbound']), fact: ForgeBindingSchema }, exact),
  Type.Object({ namespace: Type.Literal('harness.forge'), type: Type.Literal('pr/action'), fact: ForgeActionFactSchema }, exact),
])
export type ForgeActionFact = Static<typeof ForgeActionFactSchema>
export const ForgeStateSchema = Type.Object({ bindings: Type.Array(ForgeBindingSchema), actions: Type.Array(ForgeActionFactSchema) }, exact)
export const ForgeSnapshotSchema = Type.Object(
  {
    title: Type.String({ maxLength: 2000 }),
    body: Type.String({ maxLength: 16000 }),
    state: Type.Enum(['OPEN', 'CLOSED', 'MERGED']),
    draft: Type.Boolean(),
    url: Type.String({ maxLength: 4096 }),
    headSha: ForgeShaSchema,
    baseSha: ForgeShaSchema,
    headRepository: Type.Union([ForgeRepositorySchema, Type.Null()]),
    headBranch: Type.String({ maxLength: 1024 }),
    baseBranch: Type.String({ maxLength: 1024 }),
    additions: Revision,
    deletions: Revision,
    changedFiles: Revision,
    reviewDecision: Type.String({ maxLength: 100 }),
    mergeability: Type.String({ maxLength: 100 }),
    mergeState: Type.String({ maxLength: 100 }),
    canReady: Type.Boolean(),
    mergeReady: Type.Boolean(),
    methods: Type.Array(ForgeMethodSchema, { maxItems: 3 }),
    checks: Type.Array(Type.Object({ name: Type.String({ maxLength: 1000 }), status: Type.String({ maxLength: 100 }) }, exact), { maxItems: 100 }),
    checksTruncated: Type.Boolean(),
    unresolvedThreads: Revision,
    threadsTruncated: Type.Boolean(),
  },
  exact,
)
export type ForgeSnapshot = Static<typeof ForgeSnapshotSchema>
export const ForgeViewSchema = Type.Object(
  {
    repository: Type.Union([ForgeRepositorySchema, Type.Null()]),
    branch: Type.Union([Type.String({ maxLength: 1024 }), Type.Null()]),
    binding: Type.Union([ForgeBindingSchema, Type.Null()]),
    candidates: Type.Array(ForgeReferenceSchema, { maxItems: 20 }),
    snapshot: Type.Union([ForgeSnapshotSchema, Type.Null()]),
    updatedAt: Type.Union([Revision, Type.Null()]),
    refreshing: Type.Boolean(),
    error: Type.Union([ForgeFailureSchema, Type.Null()]),
    action: Type.Union([ForgeActionFactSchema, Type.Null()]),
    operationError: Type.Union([Type.String({ maxLength: 1000 }), Type.Null()]),
  },
  exact,
)
export type ForgeView = Static<typeof ForgeViewSchema>
export const ForgeScopeSchema = Type.Object({ ...ScopeInput.properties, projectId: LocalId, conversationId: LocalId }, exact)
export type ForgeScope = Static<typeof ForgeScopeSchema>
export const ForgeWatchInput = Type.Object({ ...ForgeScopeSchema.properties, watchId: LocalId, active: Type.Boolean() }, exact)
export const ForgeBindInput = Type.Object(
  { ...ForgeScopeSchema.properties, expectedBindingId: Type.Union([LocalId, Type.Null()]), reference: Type.Union([Type.String({ minLength: 1, maxLength: 4096 }), Type.Null()]) },
  exact,
)
export type ForgeBind = Static<typeof ForgeBindInput>
export const ForgeActionInput = Type.Object(
  {
    ...ForgeScopeSchema.properties,
    requestId: LocalId,
    bindingId: LocalId,
    action: Type.Enum(['ready', 'merge']),
    headSha: ForgeShaSchema,
    method: Type.Optional(ForgeMethodSchema),
    confirm: Type.Literal('execute-once'),
  },
  exact,
)
export type ForgeAction = Static<typeof ForgeActionInput>
export const ForgeReadInput = Type.Object({ ...ForgeScopeSchema.properties, bindingId: LocalId, headSha: ForgeShaSchema }, exact)
export const ForgeFileInput = Type.Object({ ...ForgeReadInput.properties, side: Type.Enum(['base', 'head']), path: Type.String({ minLength: 1, maxLength: 4096 }), commit: ForgeShaSchema }, exact)
export type ForgeFileRequest = Static<typeof ForgeFileInput>
export const ForgeFileSchema = Type.Object(
  {
    path: Type.String({ maxLength: 4096 }),
    previousPath: Type.Union([Type.String({ maxLength: 4096 }), Type.Null()]),
    status: Type.String({ maxLength: 100 }),
    additions: Revision,
    deletions: Revision,
    patch: Type.Union([Type.String({ maxLength: 65536 }), Type.Null()]),
    patchLimited: Type.Boolean(),
  },
  exact,
)
export type ForgeFile = Static<typeof ForgeFileSchema>
export const ForgeDiffSchema = Type.Object(
  { headSha: ForgeShaSchema, baseSha: ForgeShaSchema, files: Type.Array(ForgeFileSchema, { maxItems: 300 }), limited: Type.Boolean(), error: Type.Union([ForgeFailureSchema, Type.Null()]) },
  exact,
)
export type ForgeDiff = Static<typeof ForgeDiffSchema>
export const ForgeTextSchema = Type.Object({ text: Type.Union([Type.String({ maxLength: 65536 }), Type.Null()]), error: Type.Union([ForgeFailureSchema, Type.Null()]) }, exact)
export type ForgeText = Static<typeof ForgeTextSchema>
export const forgeChannels = { watch: 'forge:watch', refresh: 'forge:refresh', bind: 'forge:bind', diff: 'forge:diff', file: 'forge:file', act: 'forge:act', changed: 'forge:changed' } as const
export const forgeMethods = {
  watchForge: { channel: forgeChannels.watch, input: ForgeWatchInput, output: ForgeViewSchema },
  refreshForge: { channel: forgeChannels.refresh, input: ForgeScopeSchema, output: ForgeViewSchema },
  bindForge: { channel: forgeChannels.bind, input: ForgeBindInput, output: ForgeViewSchema },
  readForgeDiff: { channel: forgeChannels.diff, input: ForgeReadInput, output: ForgeDiffSchema },
  readForgeFile: { channel: forgeChannels.file, input: ForgeFileInput, output: ForgeTextSchema },
  actForge: { channel: forgeChannels.act, input: ForgeActionInput, output: ForgeViewSchema },
} as const satisfies Record<string, IpcMethod>
export type ForgeBridge = IpcMethodsBridge<typeof forgeMethods> & {
  onForgeChanged: (listener: () => void) => () => void
}
export const forgeReferenceKey = (ref: ForgeReference): string => `${ref.host}/${ref.owner}/${ref.name}#${ref.number}`
export const forgeReferenceUrl = (ref: ForgeReference): string => `https://${ref.host}/${ref.owner}/${ref.name}/pull/${ref.number}`
