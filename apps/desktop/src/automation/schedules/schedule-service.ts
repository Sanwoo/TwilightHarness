import type { ModelRouteState } from '@workspace/shared/capabilities'
import {
  type ScheduleCreate,
  type ScheduleDirectory,
  type ScheduleEventTrigger,
  type ScheduleEventTriggerDirectory,
  type ScheduleHistoryListOutput,
  type ScheduleHistoryRecord,
  type ScheduleHistoryState,
  type ScheduleNewSessionTarget,
  type ScheduleNewSessionTargetWish,
  type SchedulePolicy,
  type ScheduleRecord,
  type ScheduleResolvedTargetWish,
  type ScheduleRun,
  type ScheduleState,
  type ScheduleTarget,
  type ScheduleTask,
  type ScheduleTaskExpectation,
  type ScheduleUpdate,
  type ScheduleHistoryListRequest as SharedHistoryListRequest,
  type ScheduleHistoryMarkAllReadRequest as SharedHistoryMarkAllReadRequest,
  type ScheduleHistoryUpdateRequest as SharedHistoryUpdateRequest,
  DEFAULT_SCHEDULE_WORKTREE_CLEANUP_DAYS,
  SCHEDULE_EVENT_FILTER_MAX_LENGTH,
  SCHEDULE_HISTORY_LIMIT,
  SCHEDULE_HISTORY_PAGE_LIMIT,
  ScheduleInputError,
  assertScheduleTarget,
  assertScheduleTargetRecord,
  createScheduleRecord,
  isRecurringScheduleRecord,
  normalizeScheduleNetworkAllowlist,
  normalizeScheduleTarget,
  renewRecurringScheduleRecord,
  resolveScheduleTiming,
  scheduleGroupTargetSignature,
  scheduleTargetNetworkAllowlist,
  snapshotScheduleTargetNetworkAllowlist,
  validateScheduleEventTrigger,
} from '@workspace/shared/schedules'
import { canonicalJson, createSerialQueue, type JsonValue } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import type { DurableStore } from '../../storage/durable-store.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'
import {
  createScheduleRuntime,
  scheduleClock,
  type ScheduleClock,
  type ScheduleCommandRuntime,
  type ScheduleNewSessionRuntime,
  type ScheduleScriptRuntime,
  type ScheduleNotificationSource,
  type ScheduleSessionDelivery,
  type ScheduleDeliveryRequest,
  type ScheduleHistoryRuntime,
} from './schedule-runtime.ts'
import { applyPolicyUpdate, assertProcessTargetPolicy, normalizeEventPolicyInput, normalizeSchedulePolicyInput } from './schedule-policy-rules.ts'

export interface ScheduleSessionBinding {
  projectId: string
  sessionId: string
}
interface ScheduleProjectBinding {
  projectId: string
}
interface ScheduleCreateBinding extends ScheduleProjectBinding {
  target: ScheduleResolvedTargetWish
}
interface ScheduleUpdateOptions {
  route?: ModelRouteState | undefined
  signal?: AbortSignal | undefined
  guard?: (() => void) | undefined
}
interface ScheduleRunOptions {
  source?: 'manual' | 'api' | undefined
  input?: string | undefined
  signal?: AbortSignal | undefined
}
type ScheduleNewSessionResolvedWish = ScheduleNewSessionTargetWish & { route: ModelRouteState }
interface ScheduleReconfirmRequest {
  id: string
  expected: ScheduleTaskExpectation
  target?: ScheduleNewSessionResolvedWish | undefined
}
type ScheduleHistoryListRequest = Omit<SharedHistoryListRequest, 'scopeId' | 'generation'>
type ScheduleHistoryUpdateRequest = Omit<SharedHistoryUpdateRequest, 'scopeId' | 'generation'>
type ScheduleHistoryMarkAllReadRequest = Omit<SharedHistoryMarkAllReadRequest, 'scopeId' | 'generation'>
interface ScheduleGroupBinding {
  projectId: string
  groupId: string
}
interface ScheduleGroupCreateRequest {
  projectIds: string[]
  target: ScheduleNewSessionResolvedWish
  request: ScheduleCreate
  /** Per-project allowlist snapshots resolved by main from trusted project state. */
  projectAllowlists?: Record<string, readonly string[]>
}
interface ScheduleGroupUpdateRequest {
  sourceProjectId: string
  groupId: string
  request: ScheduleUpdate
  route?: ModelRouteState | undefined
}
interface ScheduleEventTriggerCreateRequest {
  projectId: string
  target: ScheduleResolvedTargetWish
  title: string
  prompt: string
  serverName: string
  method: string
  filter?: JsonValue | undefined
  policy?: SchedulePolicy | undefined
}
interface ScheduleEventTriggerUpdateRequest {
  projectId: string
  id: string
  title?: string | undefined
  prompt?: string | undefined
  target?: ScheduleResolvedTargetWish | undefined
  serverName?: string | undefined
  method?: string | undefined
  filter?: JsonValue | undefined
  clearFilter?: boolean | undefined
  policy?: SchedulePolicy | undefined
  status?: 'active' | 'inactive' | undefined
}
export interface Schedules {
  list: (binding?: Partial<ScheduleSessionBinding>) => ScheduleDirectory
  create: (binding: ScheduleCreateBinding, request: ScheduleCreate, signal?: AbortSignal, guard?: () => void) => Promise<ScheduleRecord>
  createSession: (binding: ScheduleSessionBinding, request: ScheduleCreate, signal?: AbortSignal) => Promise<ScheduleRecord>
  update: (binding: ScheduleProjectBinding, request: ScheduleUpdate, options?: ScheduleUpdateOptions) => Promise<ScheduleRecord>
  updateSession: (binding: ScheduleSessionBinding, request: ScheduleUpdate, signal?: AbortSignal) => Promise<ScheduleRecord>
  delete: (binding: ScheduleProjectBinding, id: string, signal?: AbortSignal) => Promise<boolean>
  deleteExpected: (binding: ScheduleProjectBinding, id: string, expected: ScheduleTaskExpectation, signal?: AbortSignal, guard?: () => void) => Promise<boolean>
  deleteSession: (binding: ScheduleSessionBinding, id: string, signal?: AbortSignal) => Promise<boolean>
  pause: (binding: ScheduleProjectBinding, id: string, signal?: AbortSignal, guard?: () => void) => Promise<ScheduleRecord>
  reconfirm: (binding: ScheduleProjectBinding, request: ScheduleReconfirmRequest, signal?: AbortSignal, guard?: () => void) => Promise<ScheduleRecord>
  stopSession: (sessionId: string) => Promise<number>
  removeSession: (sessionId: string) => Promise<number>
  projectActivity: (projectId: string) => {
    taskCount: number
    eventTriggerCount: number
    pendingLaunch: boolean
    scheduleDeliveryActive: boolean
    eventDeliveryActive: boolean
  }
  removeProject: (projectId: string) => Promise<number>
  createGroup: (request: ScheduleGroupCreateRequest) => Promise<ScheduleDirectory>
  getGroup: (binding: ScheduleGroupBinding) => Promise<ScheduleDirectory>
  getScheduleGroup: (binding: ScheduleGroupBinding) => Promise<ScheduleDirectory>
  updateGroup: (request: ScheduleGroupUpdateRequest) => Promise<ScheduleDirectory>
  deleteGroup: (binding: ScheduleGroupBinding) => Promise<boolean>
  listEventTriggers: (binding?: ScheduleProjectBinding) => ScheduleEventTriggerDirectory
  isEventTriggerDeliveryActive: (id: string) => boolean
  createEventTrigger: (request: ScheduleEventTriggerCreateRequest) => Promise<ScheduleEventTrigger>
  updateEventTrigger: (request: ScheduleEventTriggerUpdateRequest) => Promise<ScheduleEventTrigger>
  deleteEventTrigger: (binding: ScheduleProjectBinding, id: string) => Promise<boolean>
  listRuns: (request: ScheduleHistoryListRequest) => Promise<ScheduleHistoryListOutput>
  updateRun: (request: ScheduleHistoryUpdateRequest) => Promise<ScheduleHistoryRecord>
  markAllRunsRead: (request: ScheduleHistoryMarkAllReadRequest) => Promise<{ updated: number }>
  markAllScheduleRunsRead: (request: ScheduleHistoryMarkAllReadRequest) => Promise<{ updated: number }>
  findRun: (query: { projectId: string; runId?: string | undefined; taskId?: string | undefined }) => Promise<ScheduleHistoryRecord | undefined>
  worktreeCleanupCandidates: (now: number) => Promise<ScheduleHistoryRecord[]>
  recordWorktreeCleanup: (runId: string, state: 'removed' | 'blocked', reason?: string) => Promise<ScheduleHistoryRecord>
  runNow: (binding: ScheduleProjectBinding, id: string, sourceOrSignalOrOptions?: 'manual' | 'api' | AbortSignal | ScheduleRunOptions, source?: 'manual' | 'api') => Promise<ScheduleRun>
  requestDrive: () => void
  suspend: () => void
  dispose: () => Promise<void>
}
interface Options {
  guard: () => void
  assertTarget: (binding: ScheduleSessionBinding) => void
  assertProject?: (projectId: string) => void
  resolve: (request: ScheduleDeliveryRequest) => Promise<ScheduleSessionDelivery>
  clock?: ScheduleClock | undefined
  report?: (error: unknown) => void
  newSession?: ScheduleNewSessionRuntime | undefined
  command?: ScheduleCommandRuntime | undefined
  script?: ScheduleScriptRuntime | undefined
  historyStore?: DurableStore<ScheduleHistoryState> | undefined
  notifications?: ScheduleNotificationSource | undefined
  worktreeSnapshot?: ((taskId: string, cleanupAfterDays?: number) => ScheduleHistoryRecord['worktree']) | undefined
  eventServerExists?: ((serverName: string) => boolean) | undefined
  projectExists?: ((projectId: string) => boolean) | undefined
  validateTask?: ((task: ScheduleTask) => void) | undefined
}
interface ScheduleServiceContext {
  store: DurableStore<ScheduleState>
  history?: DurableStore<ScheduleHistoryState> | undefined
  options: Options
  clock: ScheduleClock
  runtime: ReturnType<typeof createScheduleRuntime>
  serial: <T>(operation: () => Promise<T> | T) => Promise<T>
  save: (update: (state: ScheduleState) => ScheduleState) => Promise<ScheduleState>
  pruneCache: Map<string, number>
  isClosed: () => boolean
  addressed: (projectId: string, id: string) => ScheduleTask | undefined
}

const historyTime = (record: ScheduleHistoryRecord): string => record.finishedAt ?? record.startedAt
const SCHEDULE_HISTORY_SAFE_BYTES = 12 * 1024 * 1024

const compareText = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)
const compareHistoryDesc = (left: { time: string; runId: string }, right: { time: string; runId: string }): number => compareText(right.time, left.time) || compareText(right.runId, left.runId)
const historyKey = (record: ScheduleHistoryRecord): { time: string; runId: string } => ({ time: historyTime(record), runId: record.runId })

/** Keep newest records within both the row cap and a conservative byte budget below the 16 MiB DurableStore limit. */
const pruneHistory = (records: ScheduleHistoryRecord[], sizeCache?: Map<string, number>): ScheduleHistoryRecord[] => {
  if (records.length <= SCHEDULE_HISTORY_LIMIT) {
    let bytes = 0
    let overBudget = false
    for (const record of records) {
      const cached = sizeCache?.get(record.runId)
      const size = cached ?? Buffer.byteLength(JSON.stringify(record), 'utf8')
      if (cached === undefined) sizeCache?.set(record.runId, size)
      bytes += size
      if (bytes > SCHEDULE_HISTORY_SAFE_BYTES) {
        overBudget = true
        break
      }
    }
    if (!overBudget) return records
  }
  const sorted = [...records].sort((left, right) => compareHistoryDesc(historyKey(left), historyKey(right)))
  const kept: ScheduleHistoryRecord[] = []
  let bytes = 0
  for (const record of sorted) {
    if (kept.length >= SCHEDULE_HISTORY_LIMIT) break
    const cached = sizeCache?.get(record.runId)
    const size = cached ?? Buffer.byteLength(JSON.stringify(record), 'utf8')
    if (cached === undefined) sizeCache?.set(record.runId, size)
    if (kept.length > 0 && bytes + size > SCHEDULE_HISTORY_SAFE_BYTES) break
    kept.push(record)
    bytes += size
  }
  return kept
}

const directoryOf = (state: ScheduleState): ScheduleDirectory => ({
  revision: state.revision,
  tasks: [...state.tasks].sort((a, b) => a.record.scheduledAt.localeCompare(b.record.scheduledAt) || a.record.id.localeCompare(b.record.id)),
  eventTriggers: state.eventTriggers,
})

const listSchedules = (context: ScheduleServiceContext, binding: Partial<ScheduleSessionBinding>): ScheduleDirectory => {
  if (context.isClosed()) throw new LocalOperationError('Schedule Host 已停止。')
  context.options.guard()
  const state = context.store.read()
  const tasks = state.tasks
    .filter((task) => {
      if (binding.projectId && task.projectId !== binding.projectId) return false
      return !binding.sessionId || (task.target.kind === 'session' && task.target.sessionId === binding.sessionId)
    })
    .sort((a, b) => a.record.scheduledAt.localeCompare(b.record.scheduledAt) || a.record.id.localeCompare(b.record.id))
  const unreadCount = context.history
    ? context.history.read().records.filter((record) => {
        if (record.readAt !== undefined || record.archivedAt !== undefined) return false
        if (binding.projectId && record.projectId !== binding.projectId) return false
        return !binding.sessionId || record.sessionId === binding.sessionId
      }).length
    : 0
  return { revision: state.revision, tasks, eventTriggers: state.eventTriggers, unreadCount }
}

const createSchedule = (context: ScheduleServiceContext, binding: ScheduleCreateBinding, request: ScheduleCreate, signal?: AbortSignal, guard?: () => void): Promise<ScheduleRecord> =>
  context.serial(async () => {
    guard?.()
    const now = context.clock.now()
    const record = createScheduleRecord(randomUUID(), request, now)
    const policy = normalizeSchedulePolicyInput(request.policy, now)
    const target = snapshotScheduleTargetNetworkAllowlist(normalizeScheduleTarget(binding.target), [])
    assertScheduleTargetRecord(record, target)
    assertProcessTargetPolicy(target, policy)
    context.options.assertProject?.(binding.projectId)
    if (target.kind === 'session') context.options.assertTarget({ projectId: binding.projectId, sessionId: target.sessionId })
    signal?.throwIfAborted()
    const task: ScheduleTask = {
      projectId: binding.projectId,
      target,
      record,
      ...(policy !== undefined ? { policy } : {}),
      completedRuns: 0,
      status: 'active',
      deliveries: [],
      earlierRecordsPruned: false,
      runs: [],
    }
    await context.save((state) => ({ ...state, tasks: [...state.tasks, task] }))
    context.runtime.requestDrive()
    return record
  })

const updateSchedule = (
  context: ScheduleServiceContext,
  binding: ScheduleProjectBinding & { sessionId?: string },
  request: ScheduleUpdate,
  options: ScheduleUpdateOptions = {},
): Promise<ScheduleRecord> =>
  context.serial(async () => {
    options.guard?.()
    options.signal?.throwIfAborted()
    context.options.assertProject?.(binding.projectId)
    const task = context.addressed(binding.projectId, request.id)
    if (!task || (binding.sessionId !== undefined && (task.target.kind !== 'session' || task.target.sessionId !== binding.sessionId))) throw new LocalOperationError('日程不存在。')
    if (task.groupId) throw new ScheduleInputError('invalid_rule', '多项目日程不能单独修改，请使用更新日程组。')
    if (task.pendingLaunch) throw new LocalOperationError('仍有启动中的运行，请稍后再试。')
    if (task.status === 'inactive') throw new LocalOperationError('日程已结束，请新建日程。')
    if (canonicalJson(task.record) !== canonicalJson(request.expected.record) || canonicalJson(task.target) !== canonicalJson(request.expected.target))
      throw new LocalOperationError('日程已更新，请刷新后重试。')
    const now = context.clock.now()
    const current = task.record
    const title = request.title?.trim() ?? current.title
    const prompt = request.prompt?.trim() ?? current.prompt
    if (!title || title.length > 120 || !prompt) throw new ScheduleInputError('invalid_prompt', '请输入日程名称和投递内容。')
    const { timing } = resolveScheduleTiming({ current, ...(request.change !== undefined ? { change: request.change } : {}) }, now)
    const record: ScheduleRecord = { id: current.id, title, prompt, ...timing }
    const policy = applyPolicyUpdate(task.policy, request.policy, now)
    const existingAllowlist = task.target.kind === 'session' ? undefined : scheduleTargetNetworkAllowlist(task.target)
    const requestedAllowlist = request.target ? scheduleTargetNetworkAllowlist(request.target) : undefined
    let draft: ScheduleResolvedTargetWish = task.target
    if (request.target) {
      if (task.target.kind === 'session') {
        if (request.target.kind !== 'session' || request.target.sessionId !== task.target.sessionId) throw new LocalOperationError('已有会话日程不能更改投递目标。')
      } else if (task.target.kind === 'new-session') {
        if (request.target.kind !== 'new-session') throw new LocalOperationError('日程目标类型不能切换。')
        const route = options.route ?? (canonicalJson(request.target.model) === canonicalJson(task.target.model) ? task.target.route : undefined)
        if (!route) throw new LocalOperationError('模型路由未确认，请重新选择模型并保存后重试。')
        if (route.provider !== request.target.model.provider || route.model !== request.target.model.model) throw new ScheduleInputError('invalid_rule', '模型路由与目标模型不一致。')
        draft = {
          kind: 'new-session',
          model: request.target.model,
          route,
          ...(request.target.worktree ? { worktree: request.target.worktree } : {}),
          ...(request.target.executionPolicy ? { executionPolicy: request.target.executionPolicy } : {}),
          ...(request.target.networkAllowlist !== undefined ? { networkAllowlist: request.target.networkAllowlist } : {}),
        }
      } else if (task.target.kind === 'command') {
        if (request.target.kind !== 'command') throw new LocalOperationError('日程目标类型不能切换。')
        draft = {
          kind: 'command',
          ...(request.target.cwd !== undefined ? { cwd: request.target.cwd } : {}),
          timeoutSeconds: request.target.timeoutSeconds,
          permissionPreset: request.target.permissionPreset,
          ...(request.target.networkAllowlist !== undefined ? { networkAllowlist: request.target.networkAllowlist } : {}),
        }
      } else {
        if (request.target.kind !== 'script') throw new LocalOperationError('日程目标类型不能切换。')
        draft = {
          kind: 'script',
          timeoutSeconds: request.target.timeoutSeconds,
          permissionPreset: request.target.permissionPreset,
          ...(request.target.networkAllowlist !== undefined ? { networkAllowlist: request.target.networkAllowlist } : {}),
        }
      }
    } else if (task.target.kind === 'new-session' && options.route) {
      if (options.route.provider !== task.target.model.provider || options.route.model !== task.target.model.model) throw new ScheduleInputError('invalid_rule', '模型路由与目标模型不一致。')
      draft = { ...task.target, route: options.route }
    }
    const target: ScheduleTarget = snapshotScheduleTargetNetworkAllowlist(normalizeScheduleTarget(draft), requestedAllowlist ?? existingAllowlist ?? [])
    if (task.groupId && canonicalJson(target) !== canonicalJson(task.target)) throw new ScheduleInputError('invalid_rule', '多项目日程不能单独修改目标，请使用组更新。')
    assertScheduleTargetRecord(record, target)
    assertProcessTargetPolicy(target, policy)
    const clearRetry = request.policy !== undefined && policy?.retry === undefined
    const policyChanged = canonicalJson(task.policy ?? null) !== canonicalJson(policy ?? null)
    options.signal?.throwIfAborted()
    if (canonicalJson(current) === canonicalJson(record) && canonicalJson(task.target) === canonicalJson(target) && !policyChanged && !clearRetry) return current
    await context.save((state) => ({
      ...state,
      tasks: state.tasks.map((row) => {
        if (row.record.id !== task.record.id) return row
        const { policy: _policy, retryState: _retry, ...rest } = row
        return {
          ...rest,
          record,
          target,
          ...(policy !== undefined ? { policy } : {}),
          ...(clearRetry || row.retryState === undefined ? {} : { retryState: row.retryState }),
        }
      }),
    }))
    context.runtime.requestDrive()
    return record
  })

const deleteSchedule = (context: ScheduleServiceContext, binding: ScheduleProjectBinding & { sessionId?: string }, id: string, signal?: AbortSignal): Promise<boolean> =>
  context.serial(async () => {
    signal?.throwIfAborted()
    context.options.assertProject?.(binding.projectId)
    const task = context.addressed(binding.projectId, id)
    if (!task || (binding.sessionId !== undefined && (task.target.kind !== 'session' || task.target.sessionId !== binding.sessionId))) return false
    if (task.groupId) throw new ScheduleInputError('invalid_rule', '多项目日程不能单独删除，请使用删除日程组。')
    if (task.pendingLaunch) throw new LocalOperationError('仍有启动中的运行，请稍后再试。')
    if (context.runtime.isScheduleDeliveryActive(id)) throw new LocalOperationError('日程正在投递中，请稍后再试。')
    await context.save((state) => ({ ...state, tasks: state.tasks.filter((row) => row.record.id !== id) }))
    context.runtime.requestDrive()
    return true
  })

const deleteExpectedSchedule = (
  context: ScheduleServiceContext,
  binding: ScheduleProjectBinding,
  id: string,
  expected: ScheduleTaskExpectation,
  signal?: AbortSignal,
  guard?: () => void,
): Promise<boolean> =>
  context.serial(async () => {
    guard?.()
    signal?.throwIfAborted()
    context.options.assertProject?.(binding.projectId)
    const task = context.addressed(binding.projectId, id)
    if (!task) throw new LocalOperationError('日程不存在。')
    if (task.groupId) throw new ScheduleInputError('invalid_rule', '多项目日程不能单独删除，请使用删除日程组。')
    if (task.pendingLaunch) throw new LocalOperationError('仍有启动中的运行，请稍后再试。')
    if (context.runtime.isScheduleDeliveryActive(id)) throw new LocalOperationError('日程正在投递中，请稍后再试。')
    if (canonicalJson(task.record) !== canonicalJson(expected.record) || canonicalJson(task.target) !== canonicalJson(expected.target)) throw new LocalOperationError('日程已更新，请刷新后重试。')
    signal?.throwIfAborted()
    await context.save((state) => ({ ...state, tasks: state.tasks.filter((row) => row.record.id !== id) }))
    context.runtime.requestDrive()
    return true
  })

const pauseSchedule = (context: ScheduleServiceContext, binding: ScheduleProjectBinding, id: string, signal?: AbortSignal, guard?: () => void): Promise<ScheduleRecord> =>
  context.serial(async () => {
    guard?.()
    signal?.throwIfAborted()
    context.options.assertProject?.(binding.projectId)
    const task = context.addressed(binding.projectId, id)
    if (!task) throw new LocalOperationError('日程不存在。')
    if (task.groupId) throw new ScheduleInputError('invalid_rule', '多项目日程不能单独暂停，请使用组操作。')
    if (task.pendingLaunch) throw new LocalOperationError('仍有启动中的运行，请稍后再试。')
    if (!isRecurringScheduleRecord(task.record)) throw new ScheduleInputError('invalid_rule', '仅周期性日程可以暂停。')
    if (task.target.kind === 'session') context.options.assertTarget({ projectId: binding.projectId, sessionId: task.target.sessionId })
    if (task.status === 'inactive') return task.record
    await context.save((state) => ({ ...state, tasks: state.tasks.map((row) => (row.record.id === id ? { ...row, status: 'inactive' } : row)) }))
    context.runtime.requestDrive()
    return task.record
  })

const reconfirmSchedule = (context: ScheduleServiceContext, binding: ScheduleProjectBinding, input: ScheduleReconfirmRequest, signal?: AbortSignal, guard?: () => void): Promise<ScheduleRecord> =>
  context.serial(async () => {
    guard?.()
    signal?.throwIfAborted()
    context.options.assertProject?.(binding.projectId)
    const task = context.addressed(binding.projectId, input.id)
    if (!task) throw new LocalOperationError('日程不存在。')
    if (task.groupId) throw new ScheduleInputError('invalid_rule', '多项目日程不能单独重新确认，请使用组操作。')
    if (canonicalJson(task.record) !== canonicalJson(input.expected.record) || canonicalJson(task.target) !== canonicalJson(input.expected.target))
      throw new LocalOperationError('日程已更新，请刷新后重试。')
    if (!isRecurringScheduleRecord(task.record)) throw new ScheduleInputError('invalid_rule', '仅周期性日程可以重新确认。')
    if (task.status !== 'inactive') throw new ScheduleInputError('invalid_rule', '仅已停用的周期性日程可以重新确认。')
    if (task.pendingLaunch) throw new LocalOperationError('仍有启动中的运行，请稍后再试。')
    const now = context.clock.now()
    if (task.policy?.expiresAt !== undefined && Date.parse(task.policy.expiresAt) <= now) throw new ScheduleInputError('invalid_rule', '日程已过期，不能重新确认；请编辑或新建日程。')
    if (task.policy?.maxRuns !== undefined && task.completedRuns >= task.policy.maxRuns) throw new ScheduleInputError('invalid_rule', '日程已达最大运行次数，不能重新确认；请编辑或新建日程。')
    const record = renewRecurringScheduleRecord(task.record, now)
    let resolved: ScheduleResolvedTargetWish = task.target
    if (task.target.kind === 'session') {
      context.options.assertTarget({ projectId: binding.projectId, sessionId: task.target.sessionId })
    } else if (task.target.kind === 'new-session') {
      if (!input.target || input.target.kind !== 'new-session') throw new LocalOperationError('模型路由未确认，请刷新日程并重新确认后再试。')
      if (canonicalJson(input.target.model) !== canonicalJson(task.target.model)) throw new LocalOperationError('恢复日程不能更换模型。')
      if (input.target.route.provider !== task.target.model.provider || input.target.route.model !== task.target.model.model) throw new ScheduleInputError('invalid_rule', '模型路由与目标模型不一致。')
      resolved = {
        kind: 'new-session',
        model: task.target.model,
        route: input.target.route,
        ...(task.target.worktree ? { worktree: task.target.worktree } : {}),
        ...(task.target.executionPolicy ? { executionPolicy: task.target.executionPolicy } : {}),
        networkAllowlist: task.target.networkAllowlist,
      }
    }
    const target = snapshotScheduleTargetNetworkAllowlist(normalizeScheduleTarget(resolved), [])
    assertScheduleTargetRecord(record, target)
    assertProcessTargetPolicy(target, task.policy)
    signal?.throwIfAborted()
    await context.save((state) => ({
      ...state,
      tasks: state.tasks.map((row) => {
        if (row.record.id !== task.record.id) return row
        const { retryState: _retry, ...rest } = row
        return { ...rest, record, target, status: 'active' }
      }),
    }))
    context.runtime.requestDrive()
    return record
  })

const createGroup = (context: ScheduleServiceContext, input: ScheduleGroupCreateRequest): Promise<ScheduleDirectory> =>
  context.serial(async () => {
    if (input.projectIds.length < 2 || input.projectIds.length > 20 || new Set(input.projectIds).size !== input.projectIds.length)
      throw new ScheduleInputError('invalid_rule', '多项目日程需要 2-20 个不重复的项目。')
    if (input.target.kind !== 'new-session') throw new ScheduleInputError('invalid_rule', '多项目日程仅支持新建会话目标。')
    if (input.target.worktree) throw new ScheduleInputError('invalid_rule', '多项目日程不能使用 Worktree。')
    const baseTarget = normalizeScheduleTarget(input.target)
    const now = context.clock.now()
    const policy = normalizeSchedulePolicyInput(input.request.policy, now)
    const groupId = randomUUID()
    const tasks = input.projectIds.map((projectId): ScheduleTask => {
      context.options.assertProject?.(projectId)
      const record = createScheduleRecord(randomUUID(), input.request, now)
      const target = snapshotScheduleTargetNetworkAllowlist(baseTarget, input.projectAllowlists?.[projectId] ?? [])
      assertScheduleTarget(target)
      assertScheduleTargetRecord(record, target)
      return {
        projectId,
        groupId,
        target,
        record,
        ...(policy !== undefined ? { policy } : {}),
        completedRuns: 0,
        status: 'active',
        deliveries: [],
        earlierRecordsPruned: false,
        runs: [],
      }
    })
    await context.save((state) => ({ ...state, tasks: [...state.tasks, ...tasks] }))
    context.runtime.requestDrive()
    return directoryOf(context.store.read())
  })

const groupTargetSignature = (target: ScheduleTarget): string => scheduleGroupTargetSignature(target)

const assertGroupConsistent = (tasks: ScheduleTask[]): void => {
  if (!tasks.length) throw new LocalOperationError('日程组不存在。')
  const first = tasks[0]!
  if (first.target.kind !== 'new-session' || first.target.worktree !== undefined) throw new ScheduleInputError('invalid_rule', '多项目日程仅支持无 Worktree 的新建会话目标。')
  const signature = groupTargetSignature(first.target)
  const policySignature = canonicalJson(first.policy ?? null)
  for (const row of tasks.slice(1)) {
    if (row.target.kind !== 'new-session' || row.target.worktree !== undefined || groupTargetSignature(row.target) !== signature)
      throw new ScheduleInputError('invalid_rule', '多项目日程组的副本目标已分叉，无法统一更新。')
    if (canonicalJson(row.policy ?? null) !== policySignature) throw new ScheduleInputError('invalid_rule', '多项目日程组的副本策略已分叉，无法统一更新。')
  }
}

const getGroup = (context: ScheduleServiceContext, input: ScheduleGroupBinding): Promise<ScheduleDirectory> =>
  context.serial(() => {
    const state = context.store.read()
    const groupTasks = state.tasks.filter((task) => task.groupId === input.groupId)
    if (!groupTasks.length) throw new LocalOperationError('日程组不存在。')
    if (!groupTasks.some((task) => task.projectId === input.projectId)) throw new LocalOperationError('项目不属于该日程组。')
    for (const row of groupTasks) context.options.assertProject?.(row.projectId)
    return {
      revision: state.revision,
      tasks: [...groupTasks].sort((a, b) => a.record.scheduledAt.localeCompare(b.record.scheduledAt) || a.record.id.localeCompare(b.record.id)),
      eventTriggers: state.eventTriggers,
    }
  })

const updateGroup = (context: ScheduleServiceContext, input: ScheduleGroupUpdateRequest): Promise<ScheduleDirectory> =>
  context.serial(async () => {
    context.options.assertProject?.(input.sourceProjectId)
    const state = context.store.read()
    const source = state.tasks.find((task) => task.groupId === input.groupId && task.projectId === input.sourceProjectId && task.record.id === input.request.id)
    if (!source) throw new LocalOperationError('日程不存在。')
    if (canonicalJson(source.record) !== canonicalJson(input.request.expected.record) || canonicalJson(source.target) !== canonicalJson(input.request.expected.target))
      throw new LocalOperationError('日程已更新，请刷新后重试。')
    const groupTasks = state.tasks.filter((task) => task.groupId === input.groupId)
    if (!groupTasks.length) throw new LocalOperationError('日程不存在。')
    if (groupTasks.some((task) => task.pendingLaunch)) throw new LocalOperationError('仍有启动中的运行，请稍后再试。')
    assertGroupConsistent(groupTasks)
    if (input.request.target && input.request.target.kind !== 'new-session') throw new LocalOperationError('日程目标类型不能切换。')
    if (input.request.target?.kind === 'new-session' && input.request.target.worktree) throw new ScheduleInputError('invalid_rule', '多项目日程不能使用 Worktree。')
    const requestedTarget = input.request.target?.kind === 'new-session' ? input.request.target : undefined
    // Presence (including []) switches every replica to one explicit snapshot; omission preserves existing replicas.
    const requestedAllowlist = requestedTarget ? scheduleTargetNetworkAllowlist(requestedTarget) : undefined
    const now = context.clock.now()
    const policy = applyPolicyUpdate(source.policy, input.request.policy, now)
    const clearRetry = input.request.policy !== undefined && policy?.retry === undefined
    const updates = groupTasks.map((row) => {
      context.options.assertProject?.(row.projectId)
      const currentTarget = row.target
      if (currentTarget.kind !== 'new-session') throw new ScheduleInputError('invalid_rule', '多项目日程仅支持新建会话目标。')
      if (row.status === 'inactive') throw new LocalOperationError('日程已结束，请新建日程。')
      const title = input.request.title?.trim() ?? row.record.title
      const prompt = input.request.prompt?.trim() ?? row.record.prompt
      if (!title || title.length > 120 || !prompt) throw new ScheduleInputError('invalid_prompt', '请输入日程名称和投递内容。')
      const { timing } = resolveScheduleTiming({ current: row.record, ...(input.request.change !== undefined ? { change: input.request.change } : {}) }, now)
      const record: ScheduleRecord = { id: row.record.id, title, prompt, ...timing }
      let target: ScheduleNewSessionTarget
      if (requestedTarget) {
        const route = input.route ?? (canonicalJson(requestedTarget.model) === canonicalJson(currentTarget.model) ? currentTarget.route : undefined)
        if (!route) throw new LocalOperationError('模型路由未确认，请重新选择模型并保存后重试。')
        if (route.provider !== requestedTarget.model.provider || route.model !== requestedTarget.model.model) throw new LocalOperationError('模型路由与目标模型不一致。')
        const base: ScheduleNewSessionResolvedWish = {
          kind: 'new-session',
          model: requestedTarget.model,
          route,
          ...(requestedTarget.worktree ? { worktree: requestedTarget.worktree } : {}),
          ...(requestedTarget.executionPolicy
            ? { executionPolicy: { permissionPreset: requestedTarget.executionPolicy.permissionPreset, approvalPolicy: requestedTarget.executionPolicy.approvalPolicy } }
            : {}),
        }
        const fallback = requestedAllowlist ?? normalizeScheduleNetworkAllowlist(currentTarget.networkAllowlist)
        target = snapshotScheduleTargetNetworkAllowlist(normalizeScheduleTarget(base), fallback)
      } else if (input.route) {
        if (input.route.provider !== currentTarget.model.provider || input.route.model !== currentTarget.model.model) throw new LocalOperationError('模型路由与目标模型不一致。')
        target = snapshotScheduleTargetNetworkAllowlist(normalizeScheduleTarget({ ...currentTarget, route: input.route }), normalizeScheduleNetworkAllowlist(currentTarget.networkAllowlist))
      } else {
        target = snapshotScheduleTargetNetworkAllowlist(normalizeScheduleTarget(currentTarget), normalizeScheduleNetworkAllowlist(currentTarget.networkAllowlist))
      }
      assertScheduleTargetRecord(record, target)
      const { policy: _policy, retryState: _retry, ...rest } = row
      return {
        ...rest,
        record,
        target,
        ...(policy !== undefined ? { policy } : {}),
        ...(clearRetry || row.retryState === undefined ? {} : { retryState: row.retryState }),
      }
    })
    await context.save((saved) => ({
      ...saved,
      tasks: saved.tasks.map((row) => {
        const update = updates.find((entry) => entry.record.id === row.record.id)
        return update ?? row
      }),
    }))
    context.runtime.requestDrive()
    return directoryOf(context.store.read())
  })

const deleteGroup = (context: ScheduleServiceContext, input: ScheduleGroupBinding): Promise<boolean> =>
  context.serial(async () => {
    const state = context.store.read()
    const groupTasks = state.tasks.filter((task) => task.groupId === input.groupId)
    if (!groupTasks.length) return false
    if (!groupTasks.some((task) => task.projectId === input.projectId)) throw new LocalOperationError('项目不属于该日程组。')
    if (groupTasks.some((task) => task.pendingLaunch)) throw new LocalOperationError('仍有启动中的运行，请稍后再试。')
    if (groupTasks.some((task) => context.runtime.isScheduleDeliveryActive(task.record.id))) throw new LocalOperationError('日程正在投递中，请稍后再试。')
    await context.save((saved) => ({ ...saved, tasks: saved.tasks.filter((row) => row.groupId !== input.groupId) }))
    context.runtime.requestDrive()
    return true
  })

/** Remove schedules bound to a session; activeOnly keeps inactive history for stopSession. */
const removeSessionSchedules = (context: ScheduleServiceContext, sessionId: string, activeOnly: boolean): Promise<number> =>
  context.serial(async () => {
    const ids = new Set(
      context.store
        .read()
        .tasks.filter((row) => row.target.kind === 'session' && row.target.sessionId === sessionId && (!activeOnly || row.status === 'active'))
        .map((row) => row.record.id),
    )
    if (!ids.size) return 0
    if ([...ids].some((id) => context.runtime.isScheduleDeliveryActive(id))) throw new LocalOperationError('日程正在投递中，请稍后再试。')
    await context.save((state) => ({ ...state, tasks: state.tasks.filter((row) => !ids.has(row.record.id)) }))
    context.runtime.requestDrive()
    return ids.size
  })

const removeProjectData = (context: ScheduleServiceContext, projectId: string): Promise<number> =>
  context.serial(async () => {
    const state = context.store.read()
    const tasks = state.tasks.filter((row) => row.projectId === projectId)
    const triggers = state.eventTriggers.filter((row) => row.projectId === projectId)
    if (tasks.some((row) => row.pendingLaunch) || triggers.some((row) => row.pendingLaunch)) throw new LocalOperationError('仍有启动中的运行，请稍后再试。')
    if (tasks.some((row) => context.runtime.isScheduleDeliveryActive(row.record.id)) || triggers.some((row) => context.runtime.isEventDeliveryActive(row.id)))
      throw new LocalOperationError('仍有投递中的日程或事件触发器，请稍后再试。')
    if (tasks.length || triggers.length)
      await context.save((saved) => ({
        ...saved,
        tasks: saved.tasks.filter((row) => row.projectId !== projectId),
        eventTriggers: saved.eventTriggers.filter((row) => row.projectId !== projectId),
      }))
    let historyCount = 0
    if (context.history) {
      const history = context.history
      const removed = history.read().records.filter((record) => record.projectId === projectId)
      historyCount = removed.length
      if (historyCount) {
        for (const record of removed) context.pruneCache.delete(record.runId)
        await history.commit(history.revision(), context.options.guard, (saved) => ({
          revision: saved.revision + 1,
          records: saved.records.filter((record) => record.projectId !== projectId),
        }))
      }
    }
    context.runtime.requestDrive()
    return tasks.length + triggers.length + historyCount
  })

type ScheduleEventTriggerDraft = Omit<ScheduleEventTrigger, 'target'> & { target: ScheduleResolvedTargetWish }
const validateEventTrigger = (context: ScheduleServiceContext, value: ScheduleEventTriggerDraft): ScheduleEventTrigger => {
  if (context.options.eventServerExists && !context.options.eventServerExists(value.serverName)) throw new ScheduleInputError('invalid_rule', 'MCP 服务器不存在或未启用。')
  if (value.filter !== undefined && canonicalJson(value.filter).length > SCHEDULE_EVENT_FILTER_MAX_LENGTH) throw new ScheduleInputError('invalid_rule', '事件过滤条件过长。')
  const target = snapshotScheduleTargetNetworkAllowlist(normalizeScheduleTarget(value.target), [])
  assertScheduleTarget(target)
  return validateScheduleEventTrigger({ ...value, target })
}

const listEventTriggers = (context: ScheduleServiceContext, binding: ScheduleProjectBinding | undefined): ScheduleEventTriggerDirectory => {
  if (context.isClosed()) throw new LocalOperationError('Schedule Host 已停止。')
  context.options.guard()
  const state = context.store.read()
  return {
    revision: state.revision,
    eventTriggers: state.eventTriggers.filter((trigger) => !binding?.projectId || trigger.projectId === binding.projectId),
  }
}

const createEventTrigger = (context: ScheduleServiceContext, input: ScheduleEventTriggerCreateRequest): Promise<ScheduleEventTrigger> =>
  context.serial(async () => {
    context.options.assertProject?.(input.projectId)
    if (input.target.kind === 'session') context.options.assertTarget({ projectId: input.projectId, sessionId: input.target.sessionId })
    const nowMs = context.clock.now()
    const now = new Date(nowMs).toISOString()
    const policy = normalizeEventPolicyInput(input.policy, nowMs)
    const trigger = validateEventTrigger(context, {
      id: randomUUID(),
      title: input.title,
      prompt: input.prompt,
      projectId: input.projectId,
      target: input.target,
      serverName: input.serverName,
      method: input.method,
      ...(input.filter !== undefined ? { filter: input.filter } : {}),
      ...(policy !== undefined ? { policy } : {}),
      completedRuns: 0,
      status: 'active',
      runs: [],
      createdAt: now,
      updatedAt: now,
    })
    await context.save((state) => ({ ...state, eventTriggers: [...state.eventTriggers, trigger] }))
    return trigger
  })

const updateEventTrigger = (context: ScheduleServiceContext, input: ScheduleEventTriggerUpdateRequest): Promise<ScheduleEventTrigger> =>
  context.serial(async () => {
    context.options.assertProject?.(input.projectId)
    const current = context.store.read().eventTriggers.find((row) => row.id === input.id && row.projectId === input.projectId)
    if (!current) throw new LocalOperationError('事件触发器不存在。')
    if (current.pendingLaunch) throw new LocalOperationError('仍有启动中的运行，请稍后再试。')
    if (context.runtime.isEventDeliveryActive(input.id)) throw new LocalOperationError('事件触发器正在投递中，请稍后再试。')
    if (input.clearFilter === true && input.filter !== undefined) throw new ScheduleInputError('invalid_rule', '不能同时设置和清空过滤条件。')
    const existingAllowlist = scheduleTargetNetworkAllowlist(current.target)
    const target = input.target
      ? snapshotScheduleTargetNetworkAllowlist(normalizeScheduleTarget(input.target), scheduleTargetNetworkAllowlist(input.target) ?? existingAllowlist ?? [])
      : current.target
    if (input.target && input.target.kind === 'session') context.options.assertTarget({ projectId: input.projectId, sessionId: input.target.sessionId })
    const { filter: currentFilter, policy: currentPolicy, ...withoutFilter } = current
    const nextFilter = input.clearFilter === true ? undefined : input.filter !== undefined ? input.filter : currentFilter
    const nowMs = context.clock.now()
    const nextPolicy = input.policy !== undefined ? normalizeEventPolicyInput(input.policy, nowMs) : currentPolicy
    const next: ScheduleEventTrigger = validateEventTrigger(context, {
      ...withoutFilter,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
      ...(input.target !== undefined ? { target } : {}),
      ...(input.serverName !== undefined ? { serverName: input.serverName } : {}),
      ...(input.method !== undefined ? { method: input.method } : {}),
      ...(nextFilter !== undefined ? { filter: nextFilter } : {}),
      ...(nextPolicy !== undefined ? { policy: nextPolicy } : {}),
      completedRuns: current.completedRuns,
      ...(input.status !== undefined ? { status: input.status } : {}),
      updatedAt: new Date(nowMs).toISOString(),
    })
    await context.save((state) => ({
      ...state,
      eventTriggers: state.eventTriggers.map((row) => (row.id === next.id ? next : row)),
    }))
    return next
  })

const deleteEventTrigger = (context: ScheduleServiceContext, binding: ScheduleProjectBinding, id: string): Promise<boolean> =>
  context.serial(async () => {
    const state = context.store.read()
    const current = state.eventTriggers.find((row) => row.id === id && row.projectId === binding.projectId)
    if (!current) return false
    if (current.pendingLaunch) throw new LocalOperationError('仍有启动中的运行，请稍后再试。')
    if (context.runtime.isEventDeliveryActive(id)) throw new LocalOperationError('事件触发器正在投递中，请稍后再试。')
    await context.save((saved) => ({
      ...saved,
      eventTriggers: saved.eventTriggers.filter((row) => !(row.id === id && row.projectId === binding.projectId)),
    }))
    return true
  })

const historyContext = (context: ScheduleServiceContext): DurableStore<ScheduleHistoryState> => {
  if (!context.history) throw new LocalOperationError('日程历史存储不可用。')
  return context.history
}

const encodeCursor = (record: ScheduleHistoryRecord): string => Buffer.from(`${historyTime(record)}|${record.runId}`, 'utf8').toString('base64url')

const isCanonicalHistoryInstant = (text: string): boolean => {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(text)) return false
  const epoch = Date.parse(text)
  return Number.isFinite(epoch) && new Date(epoch).toISOString() === text
}

const decodeCursor = (cursor: string): { time: string; runId: string } => {
  let text: string
  try {
    text = Buffer.from(cursor, 'base64url').toString('utf8')
  } catch {
    throw new ScheduleInputError('invalid_rule', '无效的历史游标。')
  }
  const separator = text.indexOf('|')
  if (separator <= 0 || separator === text.length - 1) throw new ScheduleInputError('invalid_rule', '无效的历史游标。')
  const time = text.slice(0, separator)
  const runId = text.slice(separator + 1)
  if (!isCanonicalHistoryInstant(time) || !/^[a-zA-Z0-9_-]{1,128}$/.test(runId)) throw new ScheduleInputError('invalid_rule', '无效的历史游标。')
  return { time, runId }
}

const listRuns = (context: ScheduleServiceContext, request: ScheduleHistoryListRequest): Promise<ScheduleHistoryListOutput> =>
  context.serial(() => {
    context.options.assertProject?.(request.projectId)
    const history = historyContext(context)
    const limit = request.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > SCHEDULE_HISTORY_PAGE_LIMIT) throw new ScheduleInputError('invalid_rule', '历史分页上限无效。')
    const cursor = request.cursor === undefined ? undefined : decodeCursor(request.cursor)
    const base = history.read().records.filter((record) => {
      if (record.projectId !== request.projectId) return false
      if (request.scheduleId !== undefined && record.scheduleId !== request.scheduleId) return false
      if (request.eventTriggerId !== undefined && record.eventTriggerId !== request.eventTriggerId) return false
      if (request.archived === true && record.archivedAt === undefined) return false
      if (request.archived === false && record.archivedAt !== undefined) return false
      if (request.status !== undefined && record.status !== request.status) return false
      return true
    })
    const unreadCount = base.filter((record) => record.readAt === undefined).length
    const filtered = base
      .filter((record) => {
        if (request.unread === true && record.readAt !== undefined) return false
        if (request.unread === false && record.readAt === undefined) return false
        if (cursor && compareHistoryDesc(historyKey(record), cursor) <= 0) return false
        return true
      })
      .sort((left, right) => compareHistoryDesc(historyKey(left), historyKey(right)))
    const records = filtered.slice(0, limit)
    const nextCursor = filtered.length > limit && records.length ? encodeCursor(records[records.length - 1]!) : undefined
    return {
      revision: history.revision(),
      records,
      ...(nextCursor ? { nextCursor } : {}),
      unreadCount,
    }
  })

const updateRun = (context: ScheduleServiceContext, request: ScheduleHistoryUpdateRequest): Promise<ScheduleHistoryRecord> =>
  context.serial(async () => {
    context.options.assertProject?.(request.projectId)
    const history = historyContext(context)
    const current = history.read().records.find((record) => record.runId === request.runId && record.projectId === request.projectId)
    if (!current) throw new LocalOperationError('运行记录不存在。')
    const now = new Date(context.clock.now()).toISOString()
    const next: ScheduleHistoryRecord = (() => {
      const { readAt, archivedAt } = current
      switch (request.action) {
        case 'read':
          return { ...current, readAt: now }
        case 'unread': {
          const nextRecord = { ...current }
          if (readAt !== undefined) delete nextRecord.readAt
          return nextRecord
        }
        case 'archive':
          return { ...current, archivedAt: now }
        case 'unarchive': {
          const nextRecord = { ...current }
          if (archivedAt !== undefined) delete nextRecord.archivedAt
          return nextRecord
        }
      }
    })()
    if (canonicalJson(next) === canonicalJson(current)) return current
    context.pruneCache.delete(request.runId)
    await history.commit(history.revision(), context.options.guard, (saved) => ({
      revision: saved.revision + 1,
      records: pruneHistory(
        saved.records.map((record) => (record.runId === request.runId ? next : record)),
        context.pruneCache,
      ),
    }))
    return next
  })

const markAllRunsRead = (context: ScheduleServiceContext, request: ScheduleHistoryMarkAllReadRequest): Promise<{ updated: number }> =>
  context.serial(async () => {
    context.options.assertProject?.(request.projectId)
    const history = historyContext(context)
    const now = new Date(context.clock.now()).toISOString()
    const matching = history
      .read()
      .records.filter(
        (record) =>
          record.projectId === request.projectId &&
          record.readAt === undefined &&
          (request.scheduleId === undefined || record.scheduleId === request.scheduleId) &&
          (request.eventTriggerId === undefined || record.eventTriggerId === request.eventTriggerId),
      )
    if (!matching.length) return { updated: 0 }
    const ids = new Set(matching.map((record) => record.runId))
    for (const id of ids) context.pruneCache.delete(id)
    await history.commit(history.revision(), context.options.guard, (saved) => ({
      revision: saved.revision + 1,
      records: pruneHistory(
        saved.records.map((record) => (ids.has(record.runId) ? { ...record, readAt: now } : record)),
        context.pruneCache,
      ),
    }))
    return { updated: matching.length }
  })

const findRun = (context: ScheduleServiceContext, query: { projectId: string; runId?: string | undefined; taskId?: string | undefined }): Promise<ScheduleHistoryRecord | undefined> =>
  context.serial(() => {
    const history = context.history
    if (!history) return undefined
    const matches = history.read().records.filter((record) => {
      if (record.projectId !== query.projectId) return false
      if (query.runId !== undefined && record.runId !== query.runId) return false
      if (query.taskId !== undefined && record.taskId !== query.taskId) return false
      return true
    })
    return matches.sort((left, right) => compareHistoryDesc(historyKey(left), historyKey(right)))[0]
  })

const worktreeCleanupCandidates = (context: ScheduleServiceContext, now: number): Promise<ScheduleHistoryRecord[]> =>
  context.serial(() => {
    const history = context.history
    if (!history) return []
    return history.read().records.filter((record) => {
      if (!record.worktree || record.worktreeCleanupState === 'removed') return false
      if (record.status !== 'launched' && record.status !== 'failed') return false
      const days = record.worktree.cleanupAfterDays ?? DEFAULT_SCHEDULE_WORKTREE_CLEANUP_DAYS
      if (now - Date.parse(historyTime(record)) < days * 86_400_000) return false
      if (record.worktreeCleanupState === 'blocked' && record.worktreeCleanupCheckedAt !== undefined && now - Date.parse(record.worktreeCleanupCheckedAt) < 86_400_000) return false
      return true
    })
  })

const recordWorktreeCleanup = (context: ScheduleServiceContext, runId: string, state: 'removed' | 'blocked', reason?: string): Promise<ScheduleHistoryRecord> =>
  context.serial(async () => {
    const history = historyContext(context)
    const current = history.read().records.find((record) => record.runId === runId)
    if (!current) throw new LocalOperationError('运行记录不存在。')
    const checkedAt = new Date(context.clock.now()).toISOString()
    const nextRecord: ScheduleHistoryRecord = {
      ...current,
      worktreeCleanupState: state,
      worktreeCleanupCheckedAt: checkedAt,
      ...(state === 'blocked' ? { worktreeCleanupReason: reason?.trim().slice(0, 500) || 'Worktree 未清理。' } : {}),
    }
    if (state === 'removed') delete nextRecord.worktreeCleanupReason
    context.pruneCache.delete(runId)
    await history.commit(history.revision(), context.options.guard, (saved) => ({
      revision: saved.revision + 1,
      records: pruneHistory(
        saved.records.map((record) => (record.runId === runId ? nextRecord : record)),
        context.pruneCache,
      ),
    }))
    return nextRecord
  })

/** Management and dispatch share one queue; reads and no-op updates never drive the timer. */
export const createScheduleService = (store: DurableStore<ScheduleState>, options: Options): Schedules => {
  const clock = options.clock ?? scheduleClock
  const chain = createSerialQueue()
  let closed = false
  const serial = <T>(operation: () => Promise<T> | T): Promise<T> =>
    chain.run((): Promise<T> => {
      if (closed) throw new LocalOperationError('Schedule Host 已停止。')
      options.guard()
      return Promise.resolve(operation())
    })
  const save = (update: (state: ScheduleState) => ScheduleState): Promise<ScheduleState> =>
    store.commit(store.revision(), options.guard, (saved) => ({ ...update(saved), revision: saved.revision + 1 }))
  const history = options.historyStore
  const pruneCache = new Map<string, number>()
  const upsertHistory = async (record: ScheduleHistoryRecord): Promise<void> => {
    if (!history) return
    const saved = history.read()
    const existing = saved.records.find((row) => row.runId === record.runId)
    pruneCache.delete(record.runId)
    const merged: ScheduleHistoryRecord = {
      ...record,
      ...(existing?.readAt !== undefined ? { readAt: existing.readAt } : {}),
      ...(existing?.archivedAt !== undefined ? { archivedAt: existing.archivedAt } : {}),
      ...(record.worktree === undefined && existing?.worktree !== undefined ? { worktree: existing.worktree } : {}),
      ...(existing?.worktreeCleanupState !== undefined ? { worktreeCleanupState: existing.worktreeCleanupState } : {}),
      ...(existing?.worktreeCleanupReason !== undefined ? { worktreeCleanupReason: existing.worktreeCleanupReason } : {}),
      ...(existing?.worktreeCleanupCheckedAt !== undefined ? { worktreeCleanupCheckedAt: existing.worktreeCleanupCheckedAt } : {}),
    }
    await history.commit(history.revision(), options.guard, (state) => ({
      revision: state.revision + 1,
      records: pruneHistory([...state.records.filter((row) => row.runId !== record.runId), merged], pruneCache),
    }))
  }
  const historyRuntime: ScheduleHistoryRuntime | undefined = history
    ? {
        upsert: upsertHistory,
        existingRunIds: () => new Set(history.read().records.map((record) => record.runId)),
        worktree: (taskId, cleanupAfterDays) => options.worktreeSnapshot?.(taskId, cleanupAfterDays),
      }
    : undefined
  const runtime = createScheduleRuntime({
    tasks: () => store.read().tasks,
    eventTriggers: () => store.read().eventTriggers,
    transact: serial,
    resolve: options.resolve,
    newSession: options.newSession,
    command: options.command,
    script: options.script,
    guard: options.guard,
    clock,
    report: options.report ?? ((error): void => console.warn('Schedule delivery not acknowledged:', error)),
    commit: async (task): Promise<void> => {
      await save((state) => ({ ...state, tasks: state.tasks.map((row) => (row.record.id === task.record.id ? task : row)) }))
    },
    commitEvent: async (trigger): Promise<void> => {
      await save((state) => ({ ...state, eventTriggers: state.eventTriggers.map((row) => (row.id === trigger.id ? trigger : row)) }))
    },
    ...(historyRuntime ? { history: historyRuntime } : {}),
    ...(options.notifications ? { notifications: options.notifications } : {}),
    ...(options.projectExists ? { projectExists: options.projectExists } : {}),
    ...(options.validateTask ? { validateTask: options.validateTask } : {}),
  })
  const context: ScheduleServiceContext = {
    store,
    history,
    options,
    clock,
    runtime,
    serial,
    save,
    pruneCache,
    isClosed: () => closed,
    addressed: (projectId, id) => store.read().tasks.find((task) => task.record.id === id && task.projectId === projectId),
  }
  return {
    list: (binding = {}) => listSchedules(context, binding),
    create: (binding, request, signal, guard) => createSchedule(context, binding, request, signal, guard),
    createSession: (binding, request, signal) => createSchedule(context, { projectId: binding.projectId, target: { kind: 'session', sessionId: binding.sessionId } }, request, signal),
    update: (binding, request, options) => updateSchedule(context, binding, request, options),
    updateSession: (binding, request, signal) => updateSchedule(context, binding, request, { signal }),
    delete: (binding, id, signal) => deleteSchedule(context, binding, id, signal),
    deleteExpected: (binding, id, expected, signal, guard) => deleteExpectedSchedule(context, binding, id, expected, signal, guard),
    deleteSession: (binding, id, signal) => deleteSchedule(context, binding, id, signal),
    pause: (binding, id, signal, guard) => pauseSchedule(context, binding, id, signal, guard),
    reconfirm: (binding, request, signal, guard) => reconfirmSchedule(context, binding, request, signal, guard),
    stopSession: (sessionId) => removeSessionSchedules(context, sessionId, true),
    removeSession: (sessionId) => removeSessionSchedules(context, sessionId, false),
    projectActivity: (projectId) => {
      context.options.guard()
      const state = context.store.read()
      const tasks = state.tasks.filter((row) => row.projectId === projectId)
      const triggers = state.eventTriggers.filter((row) => row.projectId === projectId)
      return {
        taskCount: tasks.length,
        eventTriggerCount: triggers.length,
        pendingLaunch: tasks.some((row) => row.pendingLaunch !== undefined) || triggers.some((row) => row.pendingLaunch !== undefined),
        scheduleDeliveryActive: tasks.some((row) => context.runtime.isScheduleDeliveryActive(row.record.id)),
        eventDeliveryActive: triggers.some((row) => context.runtime.isEventDeliveryActive(row.id)),
      }
    },
    removeProject: (projectId) => removeProjectData(context, projectId),
    createGroup: (request) => createGroup(context, request),
    getGroup: (binding) => getGroup(context, binding),
    getScheduleGroup: (binding) => getGroup(context, binding),
    updateGroup: (request) => updateGroup(context, request),
    deleteGroup: (binding) => deleteGroup(context, binding),
    listEventTriggers: (binding) => listEventTriggers(context, binding),
    isEventTriggerDeliveryActive: (id) => runtime.isEventDeliveryActive(id),
    createEventTrigger: (request) => createEventTrigger(context, request),
    updateEventTrigger: (request) => updateEventTrigger(context, request),
    deleteEventTrigger: (binding, id) => deleteEventTrigger(context, binding, id),
    listRuns: (request) => listRuns(context, request),
    updateRun: (request) => updateRun(context, request),
    markAllRunsRead: (request) => markAllRunsRead(context, request),
    markAllScheduleRunsRead: (request) => markAllRunsRead(context, request),
    findRun: (query) => findRun(context, query),
    worktreeCleanupCandidates: (now) => worktreeCleanupCandidates(context, now),
    recordWorktreeCleanup: (runId, state, reason) => recordWorktreeCleanup(context, runId, state, reason),
    runNow: (binding, id, sourceOrSignal, explicitSource) => {
      const runOptions: ScheduleRunOptions =
        typeof sourceOrSignal === 'string'
          ? { source: sourceOrSignal }
          : sourceOrSignal instanceof AbortSignal
            ? { signal: sourceOrSignal, ...(explicitSource ? { source: explicitSource } : {}) }
            : { ...(sourceOrSignal ?? {}), ...(explicitSource ? { source: explicitSource } : {}) }
      const signal = runOptions.signal
      const source = runOptions.source ?? 'manual'
      const input = typeof runOptions.input === 'string' && runOptions.input.trim().length > 0 ? runOptions.input : undefined
      return serial(async () => {
        signal?.throwIfAborted()
        options.assertProject?.(binding.projectId)
        const task = context.addressed(binding.projectId, id)
        if (!task) throw new LocalOperationError('日程不存在。')
        if (task.target.kind === 'session') options.assertTarget({ projectId: binding.projectId, sessionId: task.target.sessionId })
        return task.record.id
      }).then((taskId) => runtime.runNow(taskId, source, input))
    },
    requestDrive: runtime.requestDrive,
    suspend: runtime.suspend,
    dispose: async (): Promise<void> => {
      await runtime.dispose()
      await chain.drain()
      closed = true
    },
  }
}
