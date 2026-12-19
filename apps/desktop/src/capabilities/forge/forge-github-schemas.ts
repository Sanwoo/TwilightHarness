/**
 * GitHub GraphQL/REST response schemas and query field templates for the Forge provider.
 * Responses are validated at the boundary before any snapshot or file fact is admitted.
 */
import { Type } from 'typebox'
import { ForgeShaSchema } from '@workspace/shared/capabilities'

const CheckSchema = Type.Union([
  Type.Object({ __typename: Type.Literal('CheckRun'), name: Type.String(), status: Type.String(), conclusion: Type.Union([Type.String(), Type.Null()]) }),
  Type.Object({ __typename: Type.Literal('StatusContext'), context: Type.String(), state: Type.String() }),
])
const connection = <T extends import('typebox').TSchema>(schema: T) => Type.Object({ nodes: Type.Array(schema, { maxItems: 100 }), pageInfo: Type.Object({ hasNextPage: Type.Boolean() }) })
const PullSchema = Type.Object({
  title: Type.String(),
  body: Type.String(),
  state: Type.Enum(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: Type.Boolean(),
  headRefOid: ForgeShaSchema,
  baseRefOid: ForgeShaSchema,
  headRefName: Type.String(),
  baseRefName: Type.String(),
  headRepository: Type.Union([Type.Object({ name: Type.String(), owner: Type.Object({ login: Type.String() }) }), Type.Null()]),
  additions: Type.Integer({ minimum: 0 }),
  deletions: Type.Integer({ minimum: 0 }),
  changedFiles: Type.Integer({ minimum: 0 }),
  reviewDecision: Type.Union([Type.String(), Type.Null()]),
  mergeable: Type.String(),
  mergeStateStatus: Type.String(),
  viewerCanUpdate: Type.Boolean(),
  commits: Type.Object({
    nodes: Type.Array(Type.Object({ commit: Type.Object({ statusCheckRollup: Type.Union([Type.Object({ contexts: connection(CheckSchema) }), Type.Null()]) }) }), { maxItems: 1 }),
  }),
  reviewThreads: connection(Type.Object({ isResolved: Type.Boolean() })),
})

/** Repository and pull-request GraphQL response shape. */
export const RepositorySchema = Type.Object({
  viewerPermission: Type.Union([Type.String(), Type.Null()]),
  squashMergeAllowed: Type.Boolean(),
  mergeCommitAllowed: Type.Boolean(),
  rebaseMergeAllowed: Type.Boolean(),
  pullRequest: PullSchema,
})

/** GraphQL envelope admitting data or top-level errors. */
export const EnvelopeSchema = Type.Object({
  data: Type.Optional(Type.Union([Type.Record(Type.String(), Type.Unknown()), Type.Null()])),
  errors: Type.Optional(Type.Array(Type.Object({ type: Type.Optional(Type.String()), message: Type.String(), path: Type.Optional(Type.Array(Type.Union([Type.String(), Type.Integer()]))) }))),
})

/** Pull-request GraphQL field template; NUMBER is replaced per repository alias. */
export const pullRequestFields = `viewerPermission squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed pullRequest(number:NUMBER) { title body state isDraft headRefOid baseRefOid headRefName baseRefName headRepository { name owner { login } } additions deletions changedFiles reviewDecision mergeable mergeStateStatus viewerCanUpdate commits(last:1) { nodes { commit { statusCheckRollup { contexts(first:100) { nodes { __typename ... on CheckRun { name status conclusion } ... on StatusContext { context state } } pageInfo { hasNextPage } } } } } } reviewThreads(first:100) { nodes { isResolved } pageInfo { hasNextPage } } }`

/** Single file row returned by the GitHub pull files REST endpoint. */
export const FileSchema = Type.Object({
  filename: Type.String(),
  previous_filename: Type.Optional(Type.String()),
  status: Type.String(),
  additions: Type.Integer({ minimum: 0 }),
  deletions: Type.Integer({ minimum: 0 }),
  patch: Type.Optional(Type.String()),
})

/** Response shape for discovering open pull requests of a branch. */
export const DiscoverResponseSchema = Type.Object({
  data: Type.Object({
    repository: Type.Object({
      defaultBranchRef: Type.Union([Type.Object({ name: Type.String() }), Type.Null()]),
      pullRequests: Type.Object({ nodes: Type.Array(Type.Object({ number: Type.Integer(), isCrossRepository: Type.Boolean(), headRefName: Type.String() }), { maxItems: 20 }) }),
    }),
  }),
})

/** Response shape confirming a merge mutation. */
export const MergeResultSchema = Type.Object({ merged: Type.Boolean() })
