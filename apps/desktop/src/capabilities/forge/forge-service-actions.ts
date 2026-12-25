/**
 * Explicit Forge binding, diff, file read and PR action workflows.
 * Consent is persisted before dispatch; interrupted actions are never replayed.
 */
import { type ForgeAction, type ForgeBind, type ForgeDiff, type ForgeFileRequest, type ForgeScope, type ForgeView } from '@workspace/shared/capabilities'
import type { ApprovalPolicyFact } from '@workspace/shared/tasks'
import { canonicalJson } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import { operationApprovals } from '../../execution/approvals/operation-approvals.ts'
import { ForgeError, forgeFailure } from './forge-cli.ts'
import { configuredForgeHosts, forgePath, forgeReference } from './forge-github.ts'
import { applyObservation, ensureObservation, forgeOperationError, rereadBound, resolveBound, resolveForgeContext, type ForgeRuntime } from './forge-service-context.ts'
import type { ForgePoller } from './forge-service-poller.ts'

type ForgeBoundContext = ReturnType<typeof resolveBound>
type ForgeActionOutcome = 'succeeded' | 'stale' | 'failed' | 'unknown' | 'denied'

/** Bind or clear a conversation's latest PR reference after verifying the expected binding. */
export const bindForge = async (runtime: ForgeRuntime, poller: ForgePoller, input: ForgeBind): Promise<ForgeView> => {
  const ctx = resolveForgeContext(runtime.resources, runtime.abort, input)
  if ((ctx.binding?.id ?? null) !== input.expectedBindingId) throw new ForgeError('stale', 'PR 绑定已变化，请刷新。')
  const reference = input.reference === null ? null : forgeReference(input.reference.trim(), ensureObservation(runtime, input, ctx).repository)
  if (reference && !(await configuredForgeHosts()).has(reference.host)) throw new ForgeError('host-unconfigured', '企业主机未在宿主 gh 中配置，未发起访问。')
  await operationApprovals(runtime.resources).initialize(ctx.task, ctx.task.agent!.sessionId, false)
  await runtime.resources.conversations.update(
    ctx.saved.id,
    (saved) => {
      if ((saved.forge?.bindings.at(-1)?.id ?? null) !== input.expectedBindingId) throw new ForgeError('stale', 'PR 绑定已变化，请刷新。')
      return { ...saved, forge: { bindings: [...(saved.forge?.bindings ?? []), { id: randomUUID(), at: Date.now(), ref: reference }], actions: saved.forge?.actions ?? [] } }
    },
    () => {
      resolveForgeContext(runtime.resources, runtime.abort, input)
    },
  )
  runtime.observations.delete(input.conversationId)
  return poller.refresh(input)
}

/** Fetch and cache a bounded diff after re-reading the snapshot before and after the remote call. */
export const diffForge = async (runtime: ForgeRuntime, input: ForgeScope & { bindingId: string; headSha: string }): Promise<ForgeDiff> => {
  const ctx = resolveBound(runtime, input)
  try {
    await rereadBound(runtime, input)
    const result = await runtime.provider.files(ctx.ref, ctx.cwd, runtime.abort.signal)
    await rereadBound(runtime, input)
    const diff = { headSha: ctx.snapshot.headSha, baseSha: ctx.snapshot.baseSha, ...result, error: null }
    ctx.value.diff = diff
    return diff
  } catch (error: unknown) {
    return { headSha: ctx.snapshot.headSha, baseSha: ctx.snapshot.baseSha, files: [], limited: false, error: forgeFailure(error) }
  }
}

const resolveFileTarget = (
  ctx: ForgeBoundContext,
  file: ForgeDiff['files'][number],
  input: ForgeFileRequest,
): { commit: string; repository: NonNullable<ForgeBoundContext['snapshot']['headRepository'] | ForgeBoundContext['ref']> } => {
  const commit = input.side === 'head' ? ctx.snapshot.headSha : ctx.snapshot.baseSha
  if (input.commit !== commit) throw new ForgeError('denied', '文件读取必须使用此观察的完整提交 SHA。')
  if ((input.side === 'head' && file.status === 'removed') || (input.side === 'base' && file.status === 'added')) throw new ForgeError('not-found', '此侧提交没有该文件。')
  const repository = input.side === 'head' ? ctx.snapshot.headRepository : ctx.ref
  if (!repository) throw new ForgeError('not-found', 'PR head 仓库已不存在。')
  return { commit, repository }
}

/** Read one verified PR diff file from its exact observed commit side. */
export const fileForge = async (runtime: ForgeRuntime, input: ForgeFileRequest) => {
  try {
    const ctx = resolveBound(runtime, input)
    const file = ctx.value.diff?.files.find((candidate) => candidate.path === input.path)
    if (!file || !forgePath(input.path)) throw new ForgeError('denied', '仅可读取此 PR 已验证的文件路径。')
    const { commit, repository } = resolveFileTarget(ctx, file, input)
    await runtime.provider.auth(repository, ctx.cwd, runtime.abort.signal)
    const text = await runtime.provider.file(repository, commit, input.side === 'base' ? (file.previousPath ?? file.path) : file.path, ctx.cwd, runtime.abort.signal)
    resolveBound(runtime, input)
    return { text, error: null }
  } catch (error: unknown) {
    const failure = forgeFailure(error)
    if (failure.code === 'unauthenticated') {
      applyObservation(ensureObservation(runtime, input), failure)
      runtime.listeners.notify()
    }
    return { text: null, error: failure }
  }
}

const createActionGuard = (runtime: ForgeRuntime, input: ForgeAction, ctx: ReturnType<typeof resolveForgeContext>, policy: ApprovalPolicyFact): (() => void) => {
  const guard = (): void => {
    const current = resolveForgeContext(runtime.resources, runtime.abort, input)
    if (
      current.cwd !== ctx.cwd ||
      current.binding?.id !== input.bindingId ||
      forgeOperationError(runtime, input, current) ||
      operationApprovals(runtime.resources).policy(current.task.taskId, current.task.agent!.sessionId)?.id !== policy.id
    )
      throw new ForgeError('denied', 'PR 操作许可或绑定已变化。')
  }
  return guard
}

const persistPendingAction = async (runtime: ForgeRuntime, ctx: ReturnType<typeof resolveForgeContext>, input: ForgeAction, ref: ForgeBoundContext['ref'], guard: () => void): Promise<void> => {
  // Persist consent before dispatch; a pending record after restart is never replayed.
  await runtime.resources.conversations.update(
    ctx.saved.id,
    (saved) => {
      if (saved.forge?.actions.some((action) => action.outcome === 'pending' && runtime.actions.has(`${input.conversationId}:${action.id}`)))
        throw new ForgeError('denied', '此会话的 PR 操作尚未完成。')
      return {
        ...saved,
        forge: {
          ...saved.forge!,
          actions: [
            ...saved.forge!.actions,
            {
              id: input.requestId,
              bindingId: input.bindingId,
              ref,
              action: input.action,
              headSha: input.headSha,
              ...(input.method ? { method: input.method } : {}),
              at: Date.now(),
              outcome: 'pending',
              message: '显式操作已登记；若中断，请刷新确认远端状态。',
            },
          ],
        },
      }
    },
    guard,
  )
}

const actionDenied = (snapshot: Awaited<ReturnType<typeof rereadBound>>, input: ForgeAction): boolean =>
  snapshot.state !== 'OPEN' || (input.action === 'ready' ? !snapshot.draft || !snapshot.canReady || !!input.method : !snapshot.mergeReady || !input.method || !snapshot.methods.includes(input.method))

const dispatchForgeAction = async (
  runtime: ForgeRuntime,
  ctx: ReturnType<typeof resolveForgeContext>,
  input: ForgeAction,
  ref: ForgeBoundContext['ref'],
  guard: () => void,
): Promise<{ outcome: ForgeActionOutcome; message: string }> => {
  let dispatched = false
  try {
    const snapshot = await rereadBound(runtime, input)
    if (actionDenied(snapshot, input)) throw new ForgeError('denied', '当前 PR 状态或合并方法不允许此操作。')
    guard()
    dispatched = true
    await runtime.provider.act(ref, input.action, input.headSha, input.method, ctx.cwd, runtime.abort.signal, guard)
    return {
      outcome: 'succeeded',
      message: input.action === 'ready' ? 'GitHub 已确认标记 ready。' : 'GitHub 已确认合并。',
    }
  } catch (error: unknown) {
    const failure = forgeFailure(error)
    return {
      outcome: failure.code === 'stale' ? 'stale' : failure.code === 'denied' ? 'denied' : dispatched ? 'unknown' : 'failed',
      message: failure.message,
    }
  }
}

const recordActionOutcome = async (runtime: ForgeRuntime, ctx: ReturnType<typeof resolveForgeContext>, input: ForgeAction, outcome: ForgeActionOutcome, message: string): Promise<void> => {
  await runtime.resources.conversations.update(ctx.saved.id, (saved) => ({
    ...saved,
    forge: { ...saved.forge!, actions: saved.forge!.actions.map((action) => (action.id === input.requestId ? { ...action, outcome, message, finishedAt: Date.now() } : action)) },
  }))
}

const runForgeAction = async (runtime: ForgeRuntime, poller: ForgePoller, input: ForgeAction): Promise<ForgeView> => {
  const ctx = resolveForgeContext(runtime.resources, runtime.abort, input)
  const old = ctx.saved.forge?.actions.find((action) => action.id === input.requestId)
  if (old) {
    if (old.bindingId !== input.bindingId || old.action !== input.action || old.headSha !== input.headSha || old.method !== input.method) throw new ForgeError('denied', '操作标识不能绑定到不同参数。')
    return poller.refresh(input)
  }
  if (ctx.saved.forge?.actions.some((action) => action.outcome === 'pending' && runtime.actions.has(`${input.conversationId}:${action.id}`)))
    throw new ForgeError('denied', '此会话的 PR 操作尚未完成。')
  await operationApprovals(runtime.resources).initialize(ctx.task, ctx.task.agent!.sessionId, false)
  const denial = forgeOperationError(runtime, input, ctx)
  if (denial) throw new ForgeError('denied', denial)
  const initial = resolveBound(runtime, input)
  const policy = operationApprovals(runtime.resources).policy(ctx.task.taskId, ctx.task.agent!.sessionId)!
  const guard = createActionGuard(runtime, input, ctx, policy)
  await persistPendingAction(runtime, ctx, input, initial.ref, guard)
  const outcome = await dispatchForgeAction(runtime, ctx, input, initial.ref, guard)
  await recordActionOutcome(runtime, ctx, input, outcome.outcome, outcome.message)
  // Failure never implies no remote effect. Every outcome is followed by an actual read.
  return poller.refresh(input)
}

/** Deduplicate and execute one explicit PR action by conversation/request identity. */
export const performForgeAction = (runtime: ForgeRuntime, poller: ForgePoller, input: ForgeAction): Promise<ForgeView> => {
  const key = `${input.conversationId}:${input.requestId}`
  const active = runtime.actions.get(key)
  if (active) {
    if (canonicalJson(active.input) !== canonicalJson(input)) return Promise.reject(new ForgeError('denied', '操作标识不能绑定到不同参数。'))
    return active.work
  }
  const work = runForgeAction(runtime, poller, input)
  runtime.actions.set(key, { input, work })
  void work.finally(() => runtime.actions.delete(key)).catch(() => {})
  return work
}
