import { randomUUID } from 'node:crypto'
import {
  canonicalJson,
  forgeReferenceKey,
  type ForgeScope,
  type ForgeView,
  type ForgeBind,
  type ForgeAction,
  type ForgeDiff,
  type ForgeFileRequest,
  type ForgeText,
  type ForgeSnapshot,
  type ForgeReference,
  type ForgeFailure,
} from '@workspace/shared'
import type { ProfileResources } from '../app/profile-services.ts'
import type { ProcessHost } from '../process/process-host.ts'
import { operationApprovals } from '../approvals/operation-approvals.ts'
import { createForgeRunner, ForgeError, forgeFailure, type ForgeRunner } from './forge-cli.ts'
import { createGitHubProvider, configuredForgeHosts, forgeReference, forgePath } from './forge-github.ts'

interface Observation {
  repository: ForgeView['repository']
  branch: string | null
  candidates: ForgeReference[]
  snapshot: ForgeSnapshot | null
  error: ForgeFailure | null
  updatedAt: number | null
  due: number
  refreshing: boolean
  cwd: string
  bindingId: string | null
  diff?: ForgeDiff
}
export interface Forge {
  watch: (input: ForgeScope & { watchId: string; active: boolean }) => Promise<ForgeView>
  refresh: (input: ForgeScope) => Promise<ForgeView>
  bind: (input: ForgeBind) => Promise<ForgeView>
  diff: (input: ForgeScope & { bindingId: string; headSha: string }) => Promise<ForgeDiff>
  file: (input: ForgeFileRequest) => Promise<ForgeText>
  act: (input: ForgeAction) => Promise<ForgeView>
  subscribe: (listener: () => void) => () => void
  close: () => Promise<void>
}

/** Profile-owned observations have leases; only binding and explicit action facts enter the Session journal. */
export const createForge = (resources: ProfileResources, host: ProcessHost, runner: ForgeRunner = createForgeRunner(host)): Forge => {
  const provider = createGitHubProvider(runner)
  const abort = new AbortController()
  const observations = new Map<string, Observation>()
  const consumers = new Map<string, { scope: ForgeScope; expires: number }>()
  const listeners = new Set<() => void>()
  const actions = new Map<string, { input: ForgeAction; work: Promise<ForgeView> }>()
  let timer: NodeJS.Timeout | undefined
  let polling: Promise<void> | undefined
  const changed = (): void => listeners.forEach((listener) => listener())
  const context = (scope: ForgeScope) => {
    abort.signal.throwIfAborted()
    resources.revision()
    if (scope.scopeId !== resources.scope.scopeId || scope.generation !== resources.scope.generation) throw new ForgeError('denied', 'Forge Profile 已失效。')
    const identity = resources.conversations.identities().find((row) => row.id === scope.conversationId && row.projectId === scope.projectId)
    const task = identity ? resources.readTask(identity.latestTaskId) : undefined
    const saved = task ? resources.conversations.find(task.taskId) : undefined
    if (!saved || !task?.agent || !resources.projectSnapshot(scope.projectId)?.permissions.fileAccess || !task.authorization?.fileAccess) throw new ForgeError('denied', '此会话的仓库文件权限不可用。')
    const cwd = resources.workspace.processPolicy(scope.projectId, task.taskId, task.agent.sessionId, saved.cwd).cwd
    const binding = saved.forge?.bindings.at(-1) ?? null
    return { saved, task, cwd, binding }
  }
  const observation = (scope: ForgeScope): Observation => {
    const ctx = context(scope)
    const previous = observations.get(scope.conversationId)
    if (previous && previous.cwd === ctx.cwd && previous.bindingId === (ctx.binding?.id ?? null)) return previous
    const value: Observation = {
      repository: null,
      branch: null,
      candidates: [],
      snapshot: null,
      error: null,
      updatedAt: null,
      due: 0,
      refreshing: false,
      cwd: ctx.cwd,
      bindingId: ctx.binding?.id ?? null,
    }
    observations.set(scope.conversationId, value)
    return value
  }
  const operationError = (scope: ForgeScope): string | null => {
    const { task } = context(scope)
    const policy = operationApprovals(resources).policy(task.taskId, task.agent!.sessionId)
    if (!policy) return '会话操作权限尚未初始化。'
    if (policy.preset === 'read-only') return '当前会话为只读，不能修改远端 PR。'
    if (policy.policy !== 'ask' && policy.preset !== 'danger-full-access') return 'B09 策略禁止需要审批的远端操作。'
    if (resources.conversations.catalog().entries.some((entry) => entry.id === scope.conversationId && entry.archived)) return '会话已归档。'
    return null
  }
  const view = (scope: ForgeScope): ForgeView => {
    const { saved, binding } = context(scope)
    const value = observation(scope)
    return {
      repository: value.repository,
      branch: value.branch,
      binding,
      candidates: value.candidates,
      snapshot: value.snapshot,
      updatedAt: value.updatedAt,
      refreshing: value.refreshing,
      error: value.error,
      action: saved.forge?.actions.at(-1) ?? null,
      operationError: operationError(scope),
    }
  }
  const apply = (value: Observation, result: ForgeSnapshot | ForgeFailure): void => {
    value.snapshot = 'code' in result ? null : result
    value.error = 'code' in result ? result : null
    value.updatedAt = Date.now()
    value.refreshing = false
    value.due = Date.now() + (value.error?.code === 'rate-limited' ? 300000 : 30000)
    if (value.diff?.headSha !== value.snapshot?.headSha || value.diff?.baseSha !== value.snapshot?.baseSha) delete value.diff
  }
  const poll = (): Promise<void> => {
    if (polling) return polling
    const work = (async (): Promise<void> => {
      const now = Date.now()
      consumers.forEach((consumer, id) => {
        if (consumer.expires <= now) consumers.delete(id)
      })
      const scopes = [...new Map([...consumers.values()].map(({ scope }) => [scope.conversationId, scope])).values()]
      const due = scopes.flatMap((scope) => {
        try {
          const value = observation(scope)
          return value.due <= now ? [{ scope, value, ctx: context(scope) }] : []
        } catch {
          return []
        }
      })
      due.forEach(({ value }) => {
        value.refreshing = true
      })
      if (due.length) changed()
      await Promise.all(
        due.map(async ({ value, ctx }) => {
          try {
            const repository = await provider.inspect(ctx.cwd, abort.signal)
            value.repository = repository.repository
            value.branch = repository.branch
            if (!ctx.binding?.ref) {
              value.candidates = await provider.discover(repository.repository, repository.branch, ctx.cwd, abort.signal)
              value.error = value.candidates.length ? null : { code: 'no-pr', message: '当前分支没有可发现的 PR；可输入 PR URL 或编号绑定。' }
            }
          } catch (error: unknown) {
            value.error = forgeFailure(error)
            value.candidates = []
          }
          if (!ctx.binding?.ref) {
            value.refreshing = false
            value.updatedAt = Date.now()
            value.due = Date.now() + (value.error?.code === 'rate-limited' ? 300000 : 30000)
          }
        }),
      )
      const bound = due.filter(({ ctx }) => !!ctx.binding?.ref)
      // A bounded batch per host also caps GraphQL complexity and the literal argument size.
      const unique = [...new Map(bound.map(({ ctx }) => [forgeReferenceKey(ctx.binding!.ref!), ctx.binding!.ref!])).values()]
      for (let offset = 0; offset < unique.length; offset += 20) {
        const results = await provider.fetch(unique.slice(offset, offset + 20), bound[0]!.ctx.cwd, abort.signal)
        bound.forEach(({ scope, value, ctx }) => {
          if (observations.get(scope.conversationId) !== value || context(scope).binding?.id !== ctx.binding?.id) return
          const result = results.get(forgeReferenceKey(ctx.binding!.ref!))
          if (result) apply(value, result)
        })
      }
      if (due.length) changed()
      if (!consumers.size && timer) {
        clearInterval(timer)
        timer = undefined
      }
    })()
    polling = work.finally(() => {
      polling = undefined
    })
    return polling
  }
  const refresh = async (scope: ForgeScope): Promise<ForgeView> => {
    context(scope)
    if (polling) await polling
    const id = `refresh:${scope.conversationId}`
    consumers.set(id, { scope, expires: Date.now() + 30000 })
    observation(scope).due = 0
    try {
      await poll()
    } finally {
      consumers.delete(id)
    }
    return view(scope)
  }
  const bound = (input: ForgeScope & { bindingId: string; headSha: string }) => {
    const ctx = context(input)
    const value = observation(input)
    if (!ctx.binding?.ref || ctx.binding.id !== input.bindingId) throw new ForgeError('stale', 'PR 绑定已变化，请刷新。')
    if (!value.snapshot || value.snapshot.headSha !== input.headSha || value.error) throw new ForgeError('stale', 'PR 观察已失效，请刷新后重新操作。')
    return { ...ctx, ref: ctx.binding.ref, value, snapshot: value.snapshot }
  }
  const reread = async (input: ForgeScope & { bindingId: string; headSha: string }): Promise<ForgeSnapshot> => {
    const ctx = bound(input)
    const result = (await provider.fetch([ctx.ref], ctx.cwd, abort.signal)).get(forgeReferenceKey(ctx.ref))!
    context(input)
    if (observations.get(input.conversationId) !== ctx.value || context(input).binding?.id !== input.bindingId) throw new ForgeError('stale', 'PR 绑定或目录已变化。')
    apply(ctx.value, result)
    changed()
    if ('code' in result) throw new ForgeError(result.code, result.message)
    if (result.headSha !== input.headSha || result.baseSha !== ctx.snapshot.baseSha) throw new ForgeError('stale', 'PR 提交已变化，请检查刷新后的内容再操作。')
    return result
  }
  const service: Forge = {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    watch: async (input) => {
      context(input)
      if (input.active) {
        if (consumers.size >= 64 && !consumers.has(input.watchId)) throw new ForgeError('unavailable', 'Forge 订阅已达上限。')
        consumers.set(input.watchId, { scope: input, expires: Date.now() + 25000 })
        timer ??= setInterval(() => {
          void poll().catch(() => {})
        }, 1000)
        // Let concurrent panels join this host batch before the first refresh.
        setTimeout(() => {
          if (!abort.signal.aborted && consumers.has(input.watchId)) void poll().catch(() => {})
        }, 20).unref()
      } else {
        const consumer = consumers.get(input.watchId)
        if (consumer?.scope.conversationId === input.conversationId) consumers.delete(input.watchId)
        if (!consumers.size && timer) {
          clearInterval(timer)
          timer = undefined
        }
      }
      return view(input)
    },
    refresh,
    bind: async (input) => {
      const ctx = context(input)
      if ((ctx.binding?.id ?? null) !== input.expectedBindingId) throw new ForgeError('stale', 'PR 绑定已变化，请刷新。')
      const reference = input.reference === null ? null : forgeReference(input.reference.trim(), observation(input).repository)
      if (reference && !(await configuredForgeHosts()).has(reference.host)) throw new ForgeError('host-unconfigured', '企业主机未在宿主 gh 中配置，未发起访问。')
      await operationApprovals(resources).initialize(ctx.task, ctx.task.agent!.sessionId, false)
      await resources.conversations.update(
        ctx.saved.id,
        (saved) => {
          if ((saved.forge?.bindings.at(-1)?.id ?? null) !== input.expectedBindingId) throw new ForgeError('stale', 'PR 绑定已变化，请刷新。')
          return { ...saved, forge: { bindings: [...(saved.forge?.bindings ?? []), { id: randomUUID(), at: Date.now(), ref: reference }], actions: saved.forge?.actions ?? [] } }
        },
        () => {
          context(input)
        },
      )
      observations.delete(input.conversationId)
      return refresh(input)
    },
    diff: async (input) => {
      const ctx = bound(input)
      try {
        await reread(input)
        const result = await provider.files(ctx.ref, ctx.cwd, abort.signal)
        await reread(input)
        const diff = { headSha: ctx.snapshot.headSha, baseSha: ctx.snapshot.baseSha, ...result, error: null }
        ctx.value.diff = diff
        return diff
      } catch (error: unknown) {
        return { headSha: ctx.snapshot.headSha, baseSha: ctx.snapshot.baseSha, files: [], limited: false, error: forgeFailure(error) }
      }
    },
    file: async (input) => {
      try {
        const ctx = bound(input)
        const file = ctx.value.diff?.files.find((file) => file.path === input.path)
        if (!file || !forgePath(input.path)) throw new ForgeError('denied', '仅可读取此 PR 已验证的文件路径。')
        const commit = input.side === 'head' ? ctx.snapshot.headSha : ctx.snapshot.baseSha
        if (input.commit !== commit) throw new ForgeError('denied', '文件读取必须使用此观察的完整提交 SHA。')
        if ((input.side === 'head' && file.status === 'removed') || (input.side === 'base' && file.status === 'added')) throw new ForgeError('not-found', '此侧提交没有该文件。')
        const repository = input.side === 'head' ? ctx.snapshot.headRepository : ctx.ref
        if (!repository) throw new ForgeError('not-found', 'PR head 仓库已不存在。')
        await provider.auth(repository, ctx.cwd, abort.signal)
        const text = await provider.file(repository, commit, input.side === 'base' ? (file.previousPath ?? file.path) : file.path, ctx.cwd, abort.signal)
        bound(input)
        return { text, error: null }
      } catch (error: unknown) {
        const failure = forgeFailure(error)
        if (failure.code === 'unauthenticated') {
          apply(observation(input), failure)
          changed()
        }
        return { text: null, error: failure }
      }
    },
    act: (input) => {
      const key = `${input.conversationId}:${input.requestId}`
      const active = actions.get(key)
      if (active) {
        if (canonicalJson(active.input) !== canonicalJson(input)) return Promise.reject(new ForgeError('denied', '操作标识不能绑定到不同参数。'))
        return active.work
      }
      const work = (async (): Promise<ForgeView> => {
        const ctx = context(input)
        const old = ctx.saved.forge?.actions.find((action) => action.id === input.requestId)
        if (old) {
          if (old.bindingId !== input.bindingId || old.action !== input.action || old.headSha !== input.headSha || old.method !== input.method)
            throw new ForgeError('denied', '操作标识不能绑定到不同参数。')
          return refresh(input)
        }
        if (ctx.saved.forge?.actions.some((action) => action.outcome === 'pending' && actions.has(`${input.conversationId}:${action.id}`))) throw new ForgeError('denied', '此会话的 PR 操作尚未完成。')
        await operationApprovals(resources).initialize(ctx.task, ctx.task.agent!.sessionId, false)
        const denial = operationError(input)
        if (denial) throw new ForgeError('denied', denial)
        const initial = bound(input)
        const policy = operationApprovals(resources).policy(ctx.task.taskId, ctx.task.agent!.sessionId)!
        const guard = (): void => {
          const current = context(input)
          if (
            current.cwd !== ctx.cwd ||
            current.binding?.id !== input.bindingId ||
            operationError(input) ||
            operationApprovals(resources).policy(current.task.taskId, current.task.agent!.sessionId)?.id !== policy.id
          )
            throw new ForgeError('denied', 'PR 操作许可或绑定已变化。')
        }
        // Persist consent before dispatch; a pending record after restart is never replayed.
        await resources.conversations.update(
          ctx.saved.id,
          (saved) => {
            if (saved.forge?.actions.some((action) => action.outcome === 'pending' && actions.has(`${input.conversationId}:${action.id}`))) throw new ForgeError('denied', '此会话的 PR 操作尚未完成。')
            return {
              ...saved,
              forge: {
                ...saved.forge!,
                actions: [
                  ...saved.forge!.actions,
                  {
                    id: input.requestId,
                    bindingId: input.bindingId,
                    ref: initial.ref,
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
        let outcome: 'succeeded' | 'stale' | 'failed' | 'unknown' | 'denied' = 'unknown'
        let message = '远端结果未知，请刷新确认实际 PR。'
        let dispatched = false
        try {
          const snapshot = await reread(input)
          if (
            snapshot.state !== 'OPEN' ||
            (input.action === 'ready' ? !snapshot.draft || !snapshot.canReady || !!input.method : !snapshot.mergeReady || !input.method || !snapshot.methods.includes(input.method))
          )
            throw new ForgeError('denied', '当前 PR 状态或合并方法不允许此操作。')
          guard()
          dispatched = true
          await provider.act(initial.ref, input.action, input.headSha, input.method, ctx.cwd, abort.signal, guard)
          outcome = 'succeeded'
          message = input.action === 'ready' ? 'GitHub 已确认标记 ready。' : 'GitHub 已确认合并。'
        } catch (error: unknown) {
          const failure = forgeFailure(error)
          outcome = failure.code === 'stale' ? 'stale' : failure.code === 'denied' ? 'denied' : dispatched ? 'unknown' : 'failed'
          message = failure.message
        }
        await resources.conversations.update(ctx.saved.id, (saved) => ({
          ...saved,
          forge: { ...saved.forge!, actions: saved.forge!.actions.map((action) => (action.id === input.requestId ? { ...action, outcome, message, finishedAt: Date.now() } : action)) },
        }))
        // Failure never implies no remote effect. Every outcome is followed by an actual read.
        return refresh(input)
      })()
      actions.set(key, { input, work })
      void work.finally(() => actions.delete(key)).catch(() => {})
      return work
    },
    close: async () => {
      abort.abort()
      if (timer) clearInterval(timer)
      timer = undefined
      consumers.clear()
      listeners.clear()
      await Promise.allSettled([polling, ...[...actions.values()].map((action) => action.work)])
      observations.clear()
    },
  }
  return service
}
