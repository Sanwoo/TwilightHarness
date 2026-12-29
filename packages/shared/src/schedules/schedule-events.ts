import { Type, type Static } from 'typebox'
import { exact, LocalId, Revision } from '../common/identity.js'
import { ScopeInput } from '../common/ipc-contract.js'
import { JsonValueSchema, canonicalJson, type JsonValue } from '../common/json.js'
import { parseDto } from '../common/validation.js'
import { MAX_TITLE_LENGTH, SCHEDULE_EVENT_FILTER_MAX_LENGTH } from './schedule-constants.js'
import { ScheduleInstantSchema, canonicalScheduleInstant } from './schedule-instant-schema.js'
import { SchedulePolicySchema, validateSchedulePolicy, type SchedulePolicy } from './schedule-policy.js'
import { SCHEDULE_RUN_LIMIT, SchedulePendingLaunchSchema, ScheduleRunSchema, type ScheduleRun } from './schedule-run.js'
import {
  ScheduleCommandTargetSchema,
  ScheduleNewSessionTargetSchema,
  ScheduleNewSessionTargetWishSchema,
  ScheduleScriptTargetSchema,
  ScheduleSessionTargetSchema,
  ScheduleSessionTargetWishSchema,
  assertScheduleTarget,
} from './schedule-target.js'

const title = Type.String({ minLength: 1, maxLength: MAX_TITLE_LENGTH })
const prompt = Type.String({ minLength: 1, maxLength: 6000 })
const serverName = Type.String({ minLength: 1, maxLength: 200 })
const method = Type.String({ minLength: 1, maxLength: 256 })

/** Event triggers allow session, new-session, command and script targets with their shared target rules. */
export const ScheduleEventTargetSchema = Type.Union([ScheduleSessionTargetSchema, ScheduleNewSessionTargetSchema, ScheduleCommandTargetSchema, ScheduleScriptTargetSchema])
export type ScheduleEventTarget = Static<typeof ScheduleEventTargetSchema>
export const ScheduleEventTargetWishSchema = Type.Union([ScheduleSessionTargetWishSchema, ScheduleNewSessionTargetWishSchema, ScheduleCommandTargetSchema, ScheduleScriptTargetSchema])
export type ScheduleEventTargetWish = Static<typeof ScheduleEventTargetWishSchema>

/** Shared MCP event trigger contract; runs/pending launch reuse bounded schedule run summaries. */
export const ScheduleEventTriggerSchema = Type.Object(
  {
    id: LocalId,
    title,
    prompt,
    projectId: LocalId,
    target: ScheduleEventTargetSchema,
    serverName,
    method,
    filter: Type.Optional(JsonValueSchema),
    policy: Type.Optional(SchedulePolicySchema),
    completedRuns: Type.Optional(Type.Integer({ minimum: 0 })),
    status: Type.Enum(['active', 'inactive']),
    pendingLaunch: Type.Optional(SchedulePendingLaunchSchema),
    runs: Type.Array(ScheduleRunSchema, { maxItems: SCHEDULE_RUN_LIMIT }),
    createdAt: Type.Optional(ScheduleInstantSchema),
    updatedAt: Type.Optional(ScheduleInstantSchema),
  },
  exact,
)
export type ScheduleEventTrigger = Static<typeof ScheduleEventTriggerSchema>

export const ScheduleEventTriggerDirectorySchema = Type.Object({ revision: Revision, eventTriggers: Type.Array(ScheduleEventTriggerSchema) }, exact)
export type ScheduleEventTriggerDirectory = Static<typeof ScheduleEventTriggerDirectorySchema>

export const ScheduleEventTriggerListInput = Type.Object({ ...ScopeInput.properties, projectId: Type.Optional(LocalId) }, exact)
export type ScheduleEventTriggerListRequest = Static<typeof ScheduleEventTriggerListInput>

export const ScheduleEventTriggerCreateInput = Type.Object(
  {
    ...ScopeInput.properties,
    projectId: LocalId,
    target: ScheduleEventTargetWishSchema,
    title,
    prompt,
    serverName,
    method,
    filter: Type.Optional(JsonValueSchema),
    policy: Type.Optional(SchedulePolicySchema),
  },
  exact,
)
export type ScheduleEventTriggerCreateRequest = Static<typeof ScheduleEventTriggerCreateInput>

export const ScheduleEventTriggerUpdateInput = Type.Object(
  {
    ...ScopeInput.properties,
    projectId: LocalId,
    id: LocalId,
    title: Type.Optional(title),
    prompt: Type.Optional(prompt),
    target: Type.Optional(ScheduleEventTargetWishSchema),
    serverName: Type.Optional(serverName),
    method: Type.Optional(method),
    filter: Type.Optional(JsonValueSchema),
    clearFilter: Type.Optional(Type.Boolean()),
    policy: Type.Optional(SchedulePolicySchema),
    status: Type.Optional(Type.Enum(['active', 'inactive'])),
  },
  exact,
)
export type ScheduleEventTriggerUpdateRequest = Static<typeof ScheduleEventTriggerUpdateInput>

export const ScheduleEventTriggerDeleteInput = Type.Object({ ...ScopeInput.properties, projectId: LocalId, id: LocalId }, exact)
export type ScheduleEventTriggerDeleteRequest = Static<typeof ScheduleEventTriggerDeleteInput>

/** Event trigger policies only allow expiresAt and maxRuns; empty object is valid to clear. */
export const validateScheduleEventPolicy = (value: unknown): SchedulePolicy => {
  const policy = validateSchedulePolicy(value)
  if (policy.jitterSeconds !== undefined) throw new Error('事件触发器策略不支持 policy.jitterSeconds。')
  if (policy.overlap !== undefined) throw new Error('事件触发器策略不支持 policy.overlap。')
  if (policy.retry !== undefined) throw new Error('事件触发器策略不支持 policy.retry。')
  return policy
}

/** Deep JSON equality filter used by MCP event triggers; object key order never affects the match. */
export const matchesScheduleEventFilter = (filter: JsonValue | undefined, value: JsonValue): boolean => {
  if (filter === undefined) return true
  return canonicalJson(filter) === canonicalJson(value)
}

const validateRun = (run: ScheduleRun): void => {
  if (!canonicalScheduleInstant(run.occurrenceAt)) throw new Error('Invalid Schedule event trigger run occurrence instant')
  if (!canonicalScheduleInstant(run.startedAt)) throw new Error('Invalid Schedule event trigger run start instant')
  if (run.source !== 'mcp-event') throw new Error('Invalid Schedule event trigger run source')
  if (!['launched', 'failed', 'skipped'].includes(run.status)) throw new Error('Invalid Schedule event trigger run status')
}

/** Validate event trigger content, target, bounded runs and pending launch invariants. */
export const validateScheduleEventTrigger = (value: unknown): ScheduleEventTrigger => {
  const trigger = parseDto(ScheduleEventTriggerSchema, value)
  assertScheduleTarget(trigger.target)
  if (trigger.filter !== undefined && canonicalJson(trigger.filter).length > SCHEDULE_EVENT_FILTER_MAX_LENGTH) {
    throw new Error('事件过滤条件过长。')
  }
  if (trigger.policy !== undefined) validateScheduleEventPolicy(trigger.policy)
  if (trigger.completedRuns !== undefined && (!Number.isSafeInteger(trigger.completedRuns) || trigger.completedRuns < 0)) {
    throw new Error('Invalid Schedule event trigger completedRuns')
  }
  const promptValid = trigger.prompt.trim().length > 0 && trigger.prompt === trigger.prompt.trim()
  if (!promptValid && trigger.target.kind === 'command') throw new Error('命令内容不能为空且首尾不能包含空白。')
  if (!promptValid && trigger.target.kind === 'script') throw new Error('脚本内容不能为空且首尾不能包含空白。')
  if (!trigger.title.trim() || trigger.title !== trigger.title.trim() || !promptValid) {
    throw new Error('Invalid Schedule event trigger content')
  }
  if (!trigger.serverName.trim() || trigger.serverName !== trigger.serverName.trim()) throw new Error('Invalid Schedule event trigger server name')
  if (!trigger.method.trim() || trigger.method !== trigger.method.trim()) throw new Error('Invalid Schedule event trigger method')
  if (trigger.createdAt !== undefined && !canonicalScheduleInstant(trigger.createdAt)) throw new Error('Invalid Schedule event trigger creation instant')
  if (trigger.updatedAt !== undefined && !canonicalScheduleInstant(trigger.updatedAt)) throw new Error('Invalid Schedule event trigger update instant')
  if (trigger.runs.length > SCHEDULE_RUN_LIMIT) throw new Error('Schedule event trigger run history exceeds limit')
  if (new Set(trigger.runs.map((run) => run.runId)).size !== trigger.runs.length) throw new Error('Duplicate Schedule event trigger run identity')
  trigger.runs.forEach(validateRun)
  if (trigger.pendingLaunch !== undefined) {
    if (!canonicalScheduleInstant(trigger.pendingLaunch.occurrenceAt)) throw new Error('Invalid Schedule event trigger pending occurrence instant')
    if (!canonicalScheduleInstant(trigger.pendingLaunch.startedAt)) throw new Error('Invalid Schedule event trigger pending start instant')
    if (trigger.pendingLaunch.source !== undefined && trigger.pendingLaunch.source !== 'mcp-event') throw new Error('Invalid Schedule event trigger pending source')
    if (trigger.runs.some((run) => run.runId === trigger.pendingLaunch!.runId)) throw new Error('Duplicate Schedule event trigger pending launch identity')
  }
  return trigger
}
