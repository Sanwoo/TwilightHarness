/** Summary request planning, pinned-route dispatch and checkpoint publication for context compaction. */
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import { getCurrentSystemMessage, normalizeContext } from '@earendil-works/pi-ai/utils/transcript'
import type { AssistantMessage, Message } from '@earendil-works/pi-ai'
import type { ModelRoute } from '@workspace/shared/capabilities'
import { canonicalJson } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import { projectRequestImages } from '../../resources/attachments/request-images.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import { runtimeModel } from '../models/pi-model.ts'
import { readReportedUsage } from './pi-observability.ts'
import type { CompactionExecutionContext, CompactionTransaction, ConfirmedCompactionRoute, ResolvedCompactionPolicy, SummaryPlan } from './context-compaction-contract.ts'
import { assertStableContext, compactableEnd, contextTokens, matchesConfirmedRoute, publishContext, summaryInstruction } from './context-compaction-helpers.ts'

/** Inputs governing one pressure, overflow or forced summarization loop. */
export interface SummarizeConfig {
  currentTarget: ModelRoute
  policy: ResolvedCompactionPolicy
  forced: boolean
  pinned?: ConfirmedCompactionRoute
  protectedInputs: Set<string>
  hasReferences: boolean
}

interface SummaryRouteConfig {
  summaryTarget: { provider: string; model: string }
  maxTokens: number
  pinned?: ConfirmedCompactionRoute
}

const selectSummaryWindow = (
  messages: AgentMessage[],
  policy: ResolvedCompactionPolicy,
  forced: boolean,
  protectedInputs: Set<string>,
  hasReferences: boolean,
): { start: number; end: number; selected: AgentMessage[] } | undefined => {
  const end = compactableEnd(messages, forced ? 0 : policy.retainTokens, protectedInputs)
  const start = messages.findIndex((message) => message.role !== 'system')
  const selected = start < 0 ? [] : messages.slice(start, end)
  if (!selected.some((message) => message.role !== 'system' && !('compactionId' in message))) {
    if (forced && hasReferences) return undefined
    throw new LocalOperationError('上下文压缩无进展：系统前缀或不可分消息占用预算，没有可安全缩减的旧区域。')
  }
  if (contextTokens([...messages.slice(0, start), ...selected.filter((message) => message.role === 'system'), ...messages.slice(end)]) >= policy.thresholdTokens)
    throw new LocalOperationError('上下文压缩无进展：必须保留的系统前缀或完整工具调用单元已超过预算。')
  return { start, end, selected }
}

const buildSummaryPlan = (ctx: CompactionExecutionContext, tx: CompactionTransaction, window: { start: number; end: number; selected: AgentMessage[] }, config: SummaryRouteConfig): SummaryPlan => {
  const models = ctx.resources.models
  if (ctx.state().agent.mode !== 'real' || !models) throw new LocalOperationError('摘要需要可用的真实模型路由。')
  const route = models.resolve(config.summaryTarget).model
  if (config.pinned && !matchesConfirmedRoute(route, config.pinned.summary)) throw new LocalOperationError('摘要模型配置已改变。')
  const summaryModel = { ...route, maxTokens: config.maxTokens }
  const routeJson = canonicalJson(route)
  const assertSummaryRoute = (): void => {
    if (canonicalJson(models.resolve(config.summaryTarget).model) !== routeJson) throw new LocalOperationError('摘要模型配置已改变。')
  }
  const system = getCurrentSystemMessage(tx.messages as Message[])
  const summaryContext = normalizeContext({
    messages: [...(system ? [system] : []), ...window.selected.filter((message) => message.role !== 'system'), { role: 'user', content: summaryInstruction, timestamp: Date.now() }] as Message[],
  })
  if (route.api === 'openai-responses' && config.maxTokens < 16) throw new LocalOperationError('Responses 摘要输出上限至少为 16 tokens，请调整模型压缩设置。')
  if (config.maxTokens <= 0 || contextTokens(summaryContext.messages) + config.maxTokens >= summaryModel.contextWindow)
    throw new LocalOperationError('摘要请求超出所选摘要模型窗口，请配置摘要目标或更小的摘要输出上限。')
  const requestId = randomUUID()
  const requestContext = ctx.segments(JSON.stringify(summaryContext.messages))
  return {
    ...window,
    route,
    summaryModel,
    summaryContext,
    requestId,
    requestContext,
    maxTokens: config.maxTokens,
    summaryTarget: config.summaryTarget,
    assertSummaryRoute,
  }
}

const reserveSummaryRequest = async (ctx: CompactionExecutionContext, tx: CompactionTransaction, plan: SummaryPlan): Promise<void> => {
  await ctx.boundary()
  await ctx.save((current) => {
    assertStableContext(ctx, tx, current)
    return {
      ...current,
      usage: { ...current.usage, requests: current.usage.requests + 1 },
      reservations: [
        ...(current.reservations ?? []),
        {
          requestId: plan.requestId,
          purpose: 'compaction',
          sessionId: ctx.sessionId,
          turnId: ctx.turnId,
          actorId: ctx.actorId,
          attempt: current.attempt,
          model: plan.summaryModel,
          context: plan.requestContext,
          status: 'reserved',
          timing: { runId: tx.event.id, startedAt: Date.now() },
        },
      ],
    }
  }, ctx.check)
}

const loadSummaryApi = async (route: ModelRoute) =>
  route.api === 'openai-completions'
    ? (await import('@earendil-works/pi-ai/api/openai-completions.lazy')).openAICompletionsApi()
    : route.api === 'openai-responses'
      ? (await import('@earendil-works/pi-ai/api/openai-responses.lazy')).openAIResponsesApi()
      : (await import('@earendil-works/pi-ai/api/anthropic-messages.lazy')).anthropicMessagesApi()

const handleSummaryFetch = async (
  ctx: CompactionExecutionContext,
  tx: CompactionTransaction,
  plan: SummaryPlan,
  url: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
): Promise<Response> => {
  await ctx.boundary()
  if (ctx.state().reservations?.find((row) => row.requestId === plan.requestId)?.dispatchedAt !== undefined) throw new Error('Implicit summary retry refused')
  plan.assertSummaryRoute()
  const freshKey = await ctx.resources.runtimeKey(ctx.resources.scope, ctx.state().projectId, plan.summaryTarget)
  plan.assertSummaryRoute()
  await ctx.boundary()
  plan.assertSummaryRoute()
  await ctx.save((current) => {
    const reservations = current.reservations?.map((row) => (row.requestId === plan.requestId ? { ...row, dispatchedAt: Date.now() } : row))
    return { ...current, ...(reservations ? { reservations } : {}) }
  }, ctx.check)
  ctx.check()
  plan.assertSummaryRoute()
  const headers = new Headers(init?.headers)
  if (plan.route.api === 'anthropic-messages' && plan.route.provider !== 'github-copilot' && !freshKey.includes('sk-ant-oat')) {
    headers.delete('authorization')
    headers.set('x-api-key', freshKey)
  } else {
    headers.delete('x-api-key')
    headers.set('authorization', `Bearer ${freshKey}`)
  }
  return fetch(url, { ...init, headers, redirect: 'error' })
}

const createSummaryFetch =
  (ctx: CompactionExecutionContext, tx: CompactionTransaction, plan: SummaryPlan) =>
  async (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> =>
    handleSummaryFetch(ctx, tx, plan, url, init)

const finishSummaryRequest = async (ctx: CompactionExecutionContext, tx: CompactionTransaction, requestId: string, response: AssistantMessage | undefined): Promise<void> => {
  const raw = response ? JSON.stringify(response) : undefined
  const usage = raw ? readReportedUsage(raw) : undefined
  const ref = raw ? ctx.blob(raw) : undefined
  await ctx.save((current) => {
    const { browser, ...currentRest } = current
    const reservations = current.reservations?.map((row) => {
      if (row.requestId !== requestId) return row
      const { response: _response, usage: _usage, ...rest } = row
      return {
        ...rest,
        status: response?.stopReason === 'stop' && !ctx.signal.aborted ? ('completed' as const) : ('failed' as const),
        ...(ref ? { response: ref } : {}),
        ...(usage ? { usage } : {}),
        outcome: ctx.signal.aborted ? ('aborted' as const) : response?.stopReason === 'stop' ? ('completed' as const) : ('error' as const),
        timing: { ...row.timing!, endedAt: Date.now() },
      }
    })
    return {
      ...currentRest,
      ...(browser ? { browser } : {}),
      usage: { ...current.usage, outputTokens: current.usage.outputTokens + (usage?.output ?? 0) },
      ...(reservations ? { reservations } : {}),
    }
  })
}

const requestSummary = async (ctx: CompactionExecutionContext, tx: CompactionTransaction, plan: SummaryPlan): Promise<AssistantMessage> => {
  await reserveSummaryRequest(ctx, tx, plan)
  let response: AssistantMessage | undefined
  try {
    const api = await loadSummaryApi(plan.route)
    await ctx.boundary()
    const key = await ctx.resources.runtimeKey(ctx.resources.scope, ctx.state().projectId, plan.summaryTarget)
    await ctx.boundary()
    plan.assertSummaryRoute()
    // This replay has its own validated budget; streamSimple would reprice it using historical usage.
    const projected = {
      ...plan.summaryContext,
      messages: (await projectRequestImages(ctx.resources, ctx.state().projectId, plan.summaryContext.messages, plan.summaryModel, ctx.signal)) as Message[],
    }
    const stream = api.stream(runtimeModel(plan.summaryModel), projected, {
      apiKey: key,
      signal: ctx.signal,
      env: {},
      maxTokens: plan.maxTokens,
      maxRetries: 0,
      timeoutMs: 60000,
      fetch: createSummaryFetch(ctx, tx, plan),
    })
    response = await stream.result()
    if (
      response.stopReason !== 'stop' ||
      !response.content.some((part) => part.type === 'text' && part.text.trim()) ||
      response.content.some((part) => part.type !== 'text' && part.type !== 'thinking')
    )
      throw new LocalOperationError(response.errorMessage ? `摘要失败：${response.errorMessage.slice(0, 350)}` : '摘要未返回完整文本；原视图未替换。')
    return response
  } finally {
    await finishSummaryRequest(ctx, tx, plan.requestId, response)
  }
}

const publishSummaryCheckpoint = async (ctx: CompactionExecutionContext, tx: CompactionTransaction, plan: SummaryPlan, response: AssistantMessage): Promise<void> => {
  ctx.check()
  const summary = response.content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n')
    .trim()
  const shadowed = JSON.stringify(plan.selected)
  const handles =
    ctx
      .state()
      .agent.contextResources?.filter((entry) => shadowed.includes(entry.id))
      .map((entry) => `${entry.kind}: ${entry.id}`) ?? []
  const checkpoint: AgentMessage & { compactionId: string } = {
    role: 'user',
    timestamp: Date.now(),
    compactionId: tx.event.id,
    content: `Earlier conversation checkpoint. Continue from the messages that follow; omitted bytes remain available through Host references.\n<compacted-summary>\n${summary}\n</compacted-summary>${handles.length ? `\nRetained Host resources (read_context): ${handles.join('; ')}` : ''}`,
  }
  const replacement = [...tx.messages.slice(0, plan.start), checkpoint, ...plan.selected.filter((message) => message.role === 'system'), ...tx.messages.slice(plan.end)]
  if (contextTokens(replacement) >= contextTokens(tx.messages)) throw new LocalOperationError('摘要没有缩小所选历史，未提交替换。')
  tx.event.messages += plan.selected.filter((message) => message.role !== 'system').length
  tx.event.summaries++
  // System updates carry tool declarations and policy sections; retain them verbatim.
  await publishContext(ctx, tx, replacement)
}

/** Run summary attempts until the context fits or the configured retry budget is exhausted. */
export const summarizeUntilFit = async (ctx: CompactionExecutionContext, tx: CompactionTransaction, config: SummarizeConfig): Promise<void> => {
  const summaryTarget = config.currentTarget.compaction?.summaryTarget ?? { provider: config.currentTarget.provider, model: config.currentTarget.id }
  for (let attempt = 0; attempt <= (config.forced ? 0 : config.policy.compactionRetries); attempt++) {
    const window = selectSummaryWindow(tx.messages, config.policy, config.forced, config.protectedInputs, config.hasReferences)
    if (!window) break
    const plan = buildSummaryPlan(ctx, tx, window, {
      summaryTarget,
      maxTokens: config.policy.maxTokens,
      ...(config.pinned ? { pinned: config.pinned } : {}),
    })
    const response = await requestSummary(ctx, tx, plan)
    await publishSummaryCheckpoint(ctx, tx, plan, response)
    if (config.forced || contextTokens(tx.messages) < config.policy.thresholdTokens) break
    if (attempt === config.policy.compactionRetries)
      throw new LocalOperationError(`压缩 ${attempt + 1} 次后仍超过预算（本地估算 ${contextTokens(tx.messages)} / ${config.policy.thresholdTokens} tokens）。`)
  }
}
