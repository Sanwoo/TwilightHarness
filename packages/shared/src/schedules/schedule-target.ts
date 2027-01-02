import { Type, type Static } from 'typebox'
import { ModelRouteStateSchema, ModelSelectionSchema, type ModelRouteState } from '../capabilities/models.js'
import { exact, LocalId } from '../common/identity.js'
import { canonicalJson } from '../common/json.js'
import { NetworkAllowlistSchema, normalizeNetworkAllowlist } from '../tasks/network-policy.js'
import { SCHEDULE_PROCESS_TIMEOUT_MAX_SECONDS } from './schedule-constants.js'
import { ScheduleInputError } from './schedule-validation.js'

/** Worktree settings accepted by a schedule; no user-supplied branch name. */
export const ScheduleWorktreeSchema = Type.Object(
  {
    repository: Type.String({ minLength: 1, maxLength: 32768 }),
    from: Type.String({ minLength: 1, maxLength: 1024 }),
    cleanupAfterDays: Type.Optional(Type.Integer({ minimum: 1, maximum: 90 })),
  },
  exact,
)
export type ScheduleWorktree = Static<typeof ScheduleWorktreeSchema>

/** Restricted unattended execution policy for scheduled new sessions. */
export const ScheduleExecutionPolicySchema = Type.Object(
  { permissionPreset: Type.Enum(['read-only', 'workspace-write']), approvalPolicy: Type.Literal('never'), networkAllowlist: Type.Optional(NetworkAllowlistSchema) },
  exact,
)
export type ScheduleExecutionPolicy = Static<typeof ScheduleExecutionPolicySchema>

export const ScheduleCommandTargetSchema = Type.Object(
  {
    kind: Type.Literal('command'),
    cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    timeoutSeconds: Type.Integer({ minimum: 1, maximum: SCHEDULE_PROCESS_TIMEOUT_MAX_SECONDS }),
    permissionPreset: Type.Enum(['read-only', 'workspace-write']),
    networkAllowlist: NetworkAllowlistSchema,
  },
  exact,
)
export type ScheduleCommandTarget = Static<typeof ScheduleCommandTargetSchema>

export const ScheduleScriptTargetSchema = Type.Object(
  {
    kind: Type.Literal('script'),
    timeoutSeconds: Type.Integer({ minimum: 1, maximum: SCHEDULE_PROCESS_TIMEOUT_MAX_SECONDS }),
    permissionPreset: Type.Enum(['read-only', 'workspace-write']),
    networkAllowlist: NetworkAllowlistSchema,
  },
  exact,
)
export type ScheduleScriptTarget = Static<typeof ScheduleScriptTargetSchema>

export const ScheduleSessionTargetSchema = Type.Object({ kind: Type.Literal('session'), sessionId: LocalId }, exact)
export const ScheduleNewSessionTargetSchema = Type.Object(
  {
    kind: Type.Literal('new-session'),
    model: ModelSelectionSchema,
    route: ModelRouteStateSchema,
    worktree: Type.Optional(ScheduleWorktreeSchema),
    executionPolicy: Type.Optional(ScheduleExecutionPolicySchema),
    networkAllowlist: NetworkAllowlistSchema,
  },
  exact,
)
export const ScheduleTargetSchema = Type.Union([ScheduleSessionTargetSchema, ScheduleNewSessionTargetSchema, ScheduleCommandTargetSchema, ScheduleScriptTargetSchema])
export type ScheduleSessionTarget = Static<typeof ScheduleSessionTargetSchema>
export type ScheduleNewSessionTarget = Static<typeof ScheduleNewSessionTargetSchema>
export type ScheduleTarget = Static<typeof ScheduleTargetSchema>

/** Renderer/tool wish input: the server resolves the persisted route fingerprint itself. */
export const ScheduleSessionTargetWishSchema = Type.Object({ kind: Type.Literal('session'), sessionId: LocalId }, exact)
export type ScheduleSessionTargetWish = Static<typeof ScheduleSessionTargetWishSchema>
export const ScheduleNewSessionTargetWishSchema = Type.Object(
  {
    kind: Type.Literal('new-session'),
    model: ModelSelectionSchema,
    worktree: Type.Optional(ScheduleWorktreeSchema),
    executionPolicy: Type.Optional(ScheduleExecutionPolicySchema),
    networkAllowlist: Type.Optional(NetworkAllowlistSchema),
  },
  exact,
)
export const ScheduleCommandTargetWishSchema = Type.Object(
  {
    kind: Type.Literal('command'),
    cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    timeoutSeconds: Type.Integer({ minimum: 1, maximum: SCHEDULE_PROCESS_TIMEOUT_MAX_SECONDS }),
    permissionPreset: Type.Enum(['read-only', 'workspace-write']),
    networkAllowlist: Type.Optional(NetworkAllowlistSchema),
  },
  exact,
)
export type ScheduleCommandTargetWish = Static<typeof ScheduleCommandTargetWishSchema>
export const ScheduleScriptTargetWishSchema = Type.Object(
  {
    kind: Type.Literal('script'),
    timeoutSeconds: Type.Integer({ minimum: 1, maximum: SCHEDULE_PROCESS_TIMEOUT_MAX_SECONDS }),
    permissionPreset: Type.Enum(['read-only', 'workspace-write']),
    networkAllowlist: Type.Optional(NetworkAllowlistSchema),
  },
  exact,
)
export type ScheduleScriptTargetWish = Static<typeof ScheduleScriptTargetWishSchema>
export const ScheduleTargetWishSchema = Type.Union([ScheduleSessionTargetWishSchema, ScheduleNewSessionTargetWishSchema, ScheduleCommandTargetWishSchema, ScheduleScriptTargetWishSchema])
export type ScheduleNewSessionTargetWish = Static<typeof ScheduleNewSessionTargetWishSchema>
export type ScheduleTargetWish = Static<typeof ScheduleTargetWishSchema>

/** Multi-project group wishes only allow a new-session target without Worktree. */
export const ScheduleGroupTargetWishSchema = Type.Object(
  {
    kind: Type.Literal('new-session'),
    model: ModelSelectionSchema,
    executionPolicy: Type.Optional(ScheduleExecutionPolicySchema),
    networkAllowlist: Type.Optional(NetworkAllowlistSchema),
  },
  exact,
)
export type ScheduleGroupTargetWish = Static<typeof ScheduleGroupTargetWishSchema>

/** Validate and normalize a schedule network allowlist while preserving typed schedule errors. */
export const normalizeScheduleNetworkAllowlist = (value: readonly string[]): string[] => {
  try {
    return normalizeNetworkAllowlist(value)
  } catch (error: unknown) {
    throw new ScheduleInputError('invalid_rule', 'networkAllowlist 必须是有效的域名或主机白名单列表。', { cause: error })
  }
}

type NetworkAllowlistTarget = {
  kind: string
  networkAllowlist?: readonly string[]
  executionPolicy?: { networkAllowlist?: readonly string[] }
}

/** Effective explicit allowlist carried by a target; undefined means inherit the project allowlist. */
export const scheduleTargetNetworkAllowlist = (target: NetworkAllowlistTarget): string[] | undefined => {
  const value = target.kind === 'new-session' ? (target.networkAllowlist ?? target.executionPolicy?.networkAllowlist) : target.networkAllowlist
  return value === undefined ? undefined : normalizeScheduleNetworkAllowlist(value)
}

/** Canonicalize target-carried allowlists before persistence or comparison. */
export const normalizeScheduleTarget = <T extends ScheduleTargetWish>(target: T): T => {
  if (target.kind === 'session') return target
  if (target.kind === 'command' || target.kind === 'script') {
    return target.networkAllowlist === undefined ? target : ({ ...target, networkAllowlist: normalizeScheduleNetworkAllowlist(target.networkAllowlist) } as T)
  }
  const direct = target.networkAllowlist === undefined ? undefined : normalizeScheduleNetworkAllowlist(target.networkAllowlist)
  const policyAllowlist = target.executionPolicy?.networkAllowlist
  const normalizedPolicyAllowlist = policyAllowlist === undefined ? undefined : normalizeScheduleNetworkAllowlist(policyAllowlist)
  if (direct !== undefined && normalizedPolicyAllowlist !== undefined && canonicalJson(direct) !== canonicalJson(normalizedPolicyAllowlist)) {
    throw new ScheduleInputError('invalid_rule', 'networkAllowlist 与 executionPolicy.networkAllowlist 不一致。')
  }
  const executionPolicy =
    target.executionPolicy === undefined ? undefined : { ...target.executionPolicy, ...(normalizedPolicyAllowlist !== undefined ? { networkAllowlist: normalizedPolicyAllowlist } : {}) }
  return {
    ...target,
    ...(direct !== undefined ? { networkAllowlist: direct } : {}),
    ...(executionPolicy !== undefined ? { executionPolicy } : {}),
  } as T
}

/** Target shape accepted at write boundaries before the explicit allowlist snapshot is taken. */
export type ScheduleResolvedTargetWish = ScheduleSessionTargetWish | (ScheduleNewSessionTargetWish & { route: ModelRouteState }) | ScheduleCommandTargetWish | ScheduleScriptTargetWish
export type PersistedScheduleTarget<T> = T extends { kind: 'session' }
  ? T
  : T extends { kind: 'new-session' }
    ? ScheduleNewSessionTarget
    : T extends { kind: 'command' }
      ? ScheduleCommandTarget
      : T extends { kind: 'script' }
        ? ScheduleScriptTarget
        : never

/** Shared group fields excluding per-replica network allowlist snapshots. */
export const scheduleGroupTargetSignature = (target: ScheduleTarget): string =>
  target.kind === 'new-session'
    ? canonicalJson({
        kind: 'new-session',
        model: target.model,
        route: target.route,
        worktree: target.worktree ?? null,
        executionPolicy: target.executionPolicy ? { permissionPreset: target.executionPolicy.permissionPreset, approvalPolicy: target.executionPolicy.approvalPolicy } : null,
      })
    : canonicalJson(target)

/** Materialize a schedule's effective allowlist as an explicit snapshot at creation/update/reconfirm. */
export const snapshotScheduleTargetNetworkAllowlist = <T extends ScheduleResolvedTargetWish>(target: T, projectAllowlist: readonly string[]): PersistedScheduleTarget<T> => {
  if (target.kind === 'session') return target as PersistedScheduleTarget<T>
  const snapshot = normalizeScheduleNetworkAllowlist(scheduleTargetNetworkAllowlist(target) ?? projectAllowlist)
  if (target.kind === 'command' || target.kind === 'script') return normalizeScheduleTarget({ ...target, networkAllowlist: snapshot }) as PersistedScheduleTarget<T>
  return normalizeScheduleTarget({
    ...target,
    networkAllowlist: snapshot,
    ...(target.executionPolicy ? { executionPolicy: { ...target.executionPolicy, networkAllowlist: snapshot } } : {}),
  }) as PersistedScheduleTarget<T>
}

/** Persisted target invariants shared by schedule tasks and event triggers. */
export const assertScheduleTarget = (target: ScheduleTarget): void => {
  if (target.kind === 'command') {
    const extras = target as unknown as Record<string, unknown>
    if ('worktree' in extras) throw new ScheduleInputError('invalid_rule', '命令目标不能使用 Worktree。')
    if ('executionPolicy' in extras) throw new ScheduleInputError('invalid_rule', '命令目标不能使用 executionPolicy。')
    normalizeScheduleNetworkAllowlist(target.networkAllowlist)
    if (target.permissionPreset !== 'read-only' && target.permissionPreset !== 'workspace-write') {
      throw new ScheduleInputError('invalid_rule', 'command permissionPreset 仅支持 read-only 或 workspace-write。')
    }
    if (!Number.isInteger(target.timeoutSeconds) || target.timeoutSeconds < 1 || target.timeoutSeconds > SCHEDULE_PROCESS_TIMEOUT_MAX_SECONDS) {
      throw new ScheduleInputError('invalid_rule', `command timeoutSeconds 必须为 1-${SCHEDULE_PROCESS_TIMEOUT_MAX_SECONDS} 的整数。`)
    }
    if (target.cwd !== undefined && (typeof target.cwd !== 'string' || target.cwd.length === 0 || target.cwd.length > 2048 || target.cwd.includes('\0') || target.cwd.trim() !== target.cwd)) {
      throw new ScheduleInputError('invalid_rule', 'command cwd 必须为 1-2048 个字符且不能包含空字符或首尾空白。')
    }
    return
  }
  if (target.kind === 'script') {
    const extras = target as unknown as Record<string, unknown>
    if ('worktree' in extras) throw new ScheduleInputError('invalid_rule', '脚本目标不能使用 Worktree。')
    if ('executionPolicy' in extras) throw new ScheduleInputError('invalid_rule', '脚本目标不能使用 executionPolicy。')
    if ('model' in extras) throw new ScheduleInputError('invalid_rule', '脚本目标不能使用 model。')
    if ('cwd' in extras) throw new ScheduleInputError('invalid_rule', '脚本目标不支持 cwd。')
    normalizeScheduleNetworkAllowlist(target.networkAllowlist)
    if (target.permissionPreset !== 'read-only' && target.permissionPreset !== 'workspace-write') {
      throw new ScheduleInputError('invalid_rule', 'script permissionPreset 仅支持 read-only 或 workspace-write。')
    }
    if (!Number.isInteger(target.timeoutSeconds) || target.timeoutSeconds < 1 || target.timeoutSeconds > SCHEDULE_PROCESS_TIMEOUT_MAX_SECONDS) {
      throw new ScheduleInputError('invalid_rule', `script timeoutSeconds 必须为 1-${SCHEDULE_PROCESS_TIMEOUT_MAX_SECONDS} 的整数。`)
    }
    return
  }
  if (target.kind === 'new-session') {
    const directAllowlist = normalizeScheduleNetworkAllowlist(target.networkAllowlist)
    const policyAllowlist = target.executionPolicy?.networkAllowlist === undefined ? undefined : normalizeScheduleNetworkAllowlist(target.executionPolicy.networkAllowlist)
    if (policyAllowlist !== undefined && canonicalJson(directAllowlist) !== canonicalJson(policyAllowlist)) {
      throw new ScheduleInputError('invalid_rule', 'networkAllowlist 与 executionPolicy.networkAllowlist 不一致。')
    }
    if (target.worktree !== undefined) {
      if ('name' in (target.worktree as unknown as Record<string, unknown>)) throw new ScheduleInputError('invalid_rule', 'Worktree 不允许指定分支名称。')
      const cleanup = target.worktree.cleanupAfterDays
      if (cleanup !== undefined && (!Number.isInteger(cleanup) || cleanup < 1 || cleanup > 90)) {
        throw new ScheduleInputError('invalid_rule', 'Worktree cleanupAfterDays 必须为 1-90 的整数。')
      }
      if (target.executionPolicy?.permissionPreset === 'read-only') {
        throw new ScheduleInputError('invalid_rule', '只读（read-only）执行策略不能使用 Worktree。')
      }
    }
    if (target.executionPolicy !== undefined) {
      const { permissionPreset, approvalPolicy } = target.executionPolicy
      if ((permissionPreset !== 'read-only' && permissionPreset !== 'workspace-write') || approvalPolicy !== 'never') {
        throw new ScheduleInputError('invalid_rule', 'executionPolicy 仅支持 read-only 或 workspace-write 且 approvalPolicy 为 never。')
      }
    }
    return
  }
  const extras = target as unknown as Record<string, unknown>
  if ('executionPolicy' in extras) throw new ScheduleInputError('invalid_rule', 'executionPolicy 仅支持新建会话目标。')
  if ('worktree' in extras) throw new ScheduleInputError('invalid_rule', 'Worktree 仅支持新建会话目标。')
  if ('networkAllowlist' in extras) throw new ScheduleInputError('invalid_rule', 'networkAllowlist 仅支持命令、脚本和新建会话目标。')
}
