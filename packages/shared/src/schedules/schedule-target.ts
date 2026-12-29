import { Type, type Static } from 'typebox'
import { ModelRouteStateSchema, ModelSelectionSchema } from '../capabilities/models.js'
import { exact, LocalId } from '../common/identity.js'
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
export const ScheduleExecutionPolicySchema = Type.Object({ permissionPreset: Type.Enum(['read-only', 'workspace-write']), approvalPolicy: Type.Literal('never') }, exact)
export type ScheduleExecutionPolicy = Static<typeof ScheduleExecutionPolicySchema>

export const ScheduleCommandTargetSchema = Type.Object(
  {
    kind: Type.Literal('command'),
    cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    timeoutSeconds: Type.Integer({ minimum: 1, maximum: SCHEDULE_PROCESS_TIMEOUT_MAX_SECONDS }),
    permissionPreset: Type.Enum(['read-only', 'workspace-write']),
  },
  exact,
)
export type ScheduleCommandTarget = Static<typeof ScheduleCommandTargetSchema>

export const ScheduleScriptTargetSchema = Type.Object(
  {
    kind: Type.Literal('script'),
    timeoutSeconds: Type.Integer({ minimum: 1, maximum: SCHEDULE_PROCESS_TIMEOUT_MAX_SECONDS }),
    permissionPreset: Type.Enum(['read-only', 'workspace-write']),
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
  },
  exact,
)
export const ScheduleTargetSchema = Type.Union([ScheduleSessionTargetSchema, ScheduleNewSessionTargetSchema, ScheduleCommandTargetSchema, ScheduleScriptTargetSchema])
export type ScheduleSessionTarget = Static<typeof ScheduleSessionTargetSchema>
export type ScheduleNewSessionTarget = Static<typeof ScheduleNewSessionTargetSchema>
export type ScheduleTarget = Static<typeof ScheduleTargetSchema>

/** Renderer/tool wish input: the server resolves the persisted route fingerprint itself. */
export const ScheduleSessionTargetWishSchema = Type.Object({ kind: Type.Literal('session'), sessionId: LocalId }, exact)
export const ScheduleNewSessionTargetWishSchema = Type.Object(
  {
    kind: Type.Literal('new-session'),
    model: ModelSelectionSchema,
    worktree: Type.Optional(ScheduleWorktreeSchema),
    executionPolicy: Type.Optional(ScheduleExecutionPolicySchema),
  },
  exact,
)
export const ScheduleTargetWishSchema = Type.Union([ScheduleSessionTargetWishSchema, ScheduleNewSessionTargetWishSchema, ScheduleCommandTargetSchema, ScheduleScriptTargetSchema])
export type ScheduleNewSessionTargetWish = Static<typeof ScheduleNewSessionTargetWishSchema>
export type ScheduleTargetWish = Static<typeof ScheduleTargetWishSchema>

/** Multi-project group wishes only allow a new-session target without Worktree. */
export const ScheduleGroupTargetWishSchema = Type.Object(
  {
    kind: Type.Literal('new-session'),
    model: ModelSelectionSchema,
    executionPolicy: Type.Optional(ScheduleExecutionPolicySchema),
  },
  exact,
)
export type ScheduleGroupTargetWish = Static<typeof ScheduleGroupTargetWishSchema>

/** Persisted target invariants shared by schedule tasks and event triggers. */
export const assertScheduleTarget = (target: ScheduleTarget): void => {
  if (target.kind === 'command') {
    const extras = target as unknown as Record<string, unknown>
    if ('worktree' in extras) throw new ScheduleInputError('invalid_rule', '命令目标不能使用 Worktree。')
    if ('executionPolicy' in extras) throw new ScheduleInputError('invalid_rule', '命令目标不能使用 executionPolicy。')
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
    if (target.permissionPreset !== 'read-only' && target.permissionPreset !== 'workspace-write') {
      throw new ScheduleInputError('invalid_rule', 'script permissionPreset 仅支持 read-only 或 workspace-write。')
    }
    if (!Number.isInteger(target.timeoutSeconds) || target.timeoutSeconds < 1 || target.timeoutSeconds > SCHEDULE_PROCESS_TIMEOUT_MAX_SECONDS) {
      throw new ScheduleInputError('invalid_rule', `script timeoutSeconds 必须为 1-${SCHEDULE_PROCESS_TIMEOUT_MAX_SECONDS} 的整数。`)
    }
    return
  }
  if (target.kind === 'new-session') {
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
}
