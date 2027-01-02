/**
 * Module: kernel/policy/model-provider-confirmations
 * Responsibility: trusted confirmation builders for model provider endpoint, credential, remove and switch changes.
 * Boundary: pure functions over provider views and route summaries; no runtime state or Electron access.
 */
import type { ModelProvider, ModelProviderView } from '@workspace/shared/capabilities'
import { canonicalJson } from '@workspace/shared/common'
import { providerSummaryLines, providerSummaryTargets, type SummaryRouteReference } from './model-routes.ts'
import { escapedText, modelSummaryRouteText, type ModelSummaryRoute, type TrustedConfirmationRequest } from './shared.ts'

type PreviousProvider = Pick<ModelProviderView, 'id' | 'name' | 'baseURL' | 'api' | 'hasKey' | 'models'> | undefined
type NextProvider = Pick<ModelProvider, 'id' | 'name' | 'baseURL' | 'api' | 'models'>

/** Return whether saving a model provider expands endpoint or credential authority. */
export const requiresModelProviderConfirmation = (previous: ModelProviderView | undefined, next: Pick<ModelProvider, 'baseURL' | 'api' | 'models'>, replacesKey = false): boolean =>
  !previous || previous.baseURL !== next.baseURL || previous.api !== next.api || providerSummaryTargets(previous.models) !== providerSummaryTargets(next.models) || replacesKey

const providerEndpointLines = (
  previous: PreviousProvider,
  next: NextProvider,
  summaryProviders: readonly Pick<ModelProvider, 'id' | 'baseURL' | 'api'>[],
  previousSummaryProviders: readonly Pick<ModelProvider, 'id' | 'baseURL' | 'api'>[],
): string[] => {
  const previousSummaries = providerSummaryLines(previous?.models ?? [], previousSummaryProviders)
  const nextSummaries = providerSummaryLines(next.models, summaryProviders)
  return [
    `接口：${escapedText(next.name)}（${escapedText(next.id)}）`,
    ...(previous
      ? [`Base URL：${escapedText(previous.baseURL)} → ${escapedText(next.baseURL)}`, `API：${escapedText(previous.api)} → ${escapedText(next.api)}`]
      : [`Base URL：${escapedText(next.baseURL)}`, `API：${escapedText(next.api)}`]),
    ...(previousSummaries.length || nextSummaries.length
      ? ['摘要路由：', ...(previous ? ['旧：', ...(previousSummaries.length ? previousSummaries : ['- 无']), '新：', ...(nextSummaries.length ? nextSummaries : ['- 无'])] : nextSummaries)]
      : []),
  ]
}

const providerCredentialLines = (previous: PreviousProvider, replacesKey: boolean): string[] => [
  ...(previous?.hasKey && !replacesKey
    ? ['现有 API Key 保留，可能发送到新端点。']
    : replacesKey
      ? [previous?.hasKey ? '将替换已保存的 API Key（明文保存）。' : 'API Key 将明文保存。']
      : [previous ? '未保存 API Key。' : '不会新增 API Key。']),
]

const summaryReferenceLines = (summaryReferences: readonly SummaryRouteReference[]): string[] =>
  summaryReferences.length
    ? [`摘要路由引用：${summaryReferences.map((reference) => `${escapedText(reference.provider)}/${escapedText(reference.model)} → ${escapedText(reference.targetModel)}`).join('；')}`]
    : []

/** Confirmation listing model provider endpoint and catalog changes. */
export const modelProviderConfirmation = (
  previous: PreviousProvider,
  next: NextProvider,
  replacesKey: boolean,
  references = 0,
  summaryProviders: readonly Pick<ModelProvider, 'id' | 'baseURL' | 'api'>[] = [],
  previousSummaryProviders: readonly Pick<ModelProvider, 'id' | 'baseURL' | 'api'>[] = summaryProviders,
  summaryReferences: readonly SummaryRouteReference[] = [],
): TrustedConfirmationRequest => {
  const endpointChanged = !previous || previous.baseURL !== next.baseURL || previous.api !== next.api || providerSummaryTargets(previous.models) !== providerSummaryTargets(next.models)
  const credentialOnly = !!previous && !endpointChanged && replacesKey
  const message = !previous
    ? `添加模型接口「${escapedText(next.name)}」？`
    : credentialOnly
      ? `更新模型接口「${escapedText(next.name)}」的 API Key？`
      : `修改模型接口「${escapedText(next.name)}」的端点、协议或摘要模型路由？`
  return {
    kind: 'model-endpoint',
    title: !previous ? '添加模型服务接口' : credentialOnly ? '修改模型接口 API Key' : '修改模型服务端点',
    message,
    detail: [
      ...providerEndpointLines(previous, next, summaryProviders, previousSummaryProviders),
      ...providerCredentialLines(previous, replacesKey),
      ...(references > 0 ? [`被 ${references} 个已有任务或默认模型引用。`] : []),
      ...summaryReferenceLines(summaryReferences),
      '端点、摘要路由或 API Key 变化会改变数据去向；请核对。',
    ].join('\n'),
    confirmLabel: !previous ? '确认添加接口' : credentialOnly ? '确认更新 API Key' : '确认修改端点',
    cancelLabel: '取消',
  }
}

/** Confirmation for removing a model provider and its credentials. */
export const modelRemoveConfirmation = (
  provider: Pick<ModelProviderView, 'id' | 'name' | 'baseURL' | 'api'>,
  references: number,
  summaryReferences: readonly SummaryRouteReference[] = [],
): TrustedConfirmationRequest => ({
  kind: 'model-remove',
  title: '删除模型服务接口',
  message: `删除模型接口「${escapedText(provider.name)}」？`,
  detail: [
    `接口：${escapedText(provider.name)}（${escapedText(provider.id)}）`,
    `Base URL：${escapedText(provider.baseURL)}（${escapedText(provider.api)}）`,
    ...(references > 0 ? [`被 ${references} 个已有任务或默认模型引用。`] : []),
    ...summaryReferenceLines(summaryReferences),
    '将删除接口与明文 API Key。',
  ].join('\n'),
  confirmLabel: '确认删除接口',
  cancelLabel: '取消',
})

/** Return whether switching the default or task model changes authority. */
export const requiresModelSwitchConfirmation = (
  previous: { provider: string; baseURL?: string; api?: string; summary?: ModelSummaryRoute } | undefined,
  next: { provider: string; baseURL?: string; api?: string; summary?: ModelSummaryRoute },
): boolean =>
  !previous || previous.provider !== next.provider || previous.baseURL !== next.baseURL || previous.api !== next.api || canonicalJson(previous.summary ?? null) !== canonicalJson(next.summary ?? null)

/** Confirmation for switching a task or default model route. */
export const modelSwitchConfirmation = (input: {
  project: { id: string; name: string }
  taskId: string
  conversationId: string
  previous?: { provider: string; model: string; baseURL?: string; api?: string; summary?: ModelSummaryRoute }
  next: { provider: string; model: string; baseURL?: string; api?: string; summary?: ModelSummaryRoute }
}): TrustedConfirmationRequest => ({
  kind: 'model-switch',
  title: '切换会话模型端点',
  message: '将会话切换到其他模型端点？',
  detail: [
    `项目：${escapedText(input.project.name)} · 任务：${escapedText(input.taskId)}`,
    `原模型：${input.previous ? `${escapedText(input.previous.provider)}/${escapedText(input.previous.model)} · ${escapedText(input.previous.baseURL ?? '未知端点')}` : '无'}`,
    ...(input.previous?.summary ? [`原摘要模型：${modelSummaryRouteText(input.previous.summary)}`] : []),
    `新模型：${escapedText(input.next.provider)}/${escapedText(input.next.model)} · ${escapedText(input.next.baseURL ?? '未知端点')}`,
    ...(input.next.summary ? [`新摘要模型：${modelSummaryRouteText(input.next.summary)}`] : []),
    '切换后请求将发送到新端点。',
  ].join('\n'),
  confirmLabel: '确认切换模型端点',
  cancelLabel: '取消',
})
