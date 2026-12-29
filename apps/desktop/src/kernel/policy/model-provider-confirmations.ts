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
      ? [
          '',
          '摘要模型路由（上下文压缩摘要请求会发送到这些端点）：',
          ...(previous
            ? ['旧：', ...(previousSummaries.length ? previousSummaries : ['- 无自定义摘要路由']), '新：', ...(nextSummaries.length ? nextSummaries : ['- 无自定义摘要路由'])]
            : nextSummaries),
        ]
      : []),
  ]
}

const providerCredentialLines = (previous: PreviousProvider, replacesKey: boolean): string[] => [
  ...(previous?.hasKey && !replacesKey
    ? ['现有本机 API Key 会保留（明文保存在本机配置文件中），并可能在后续模型请求或目录读取时发送到新的 Base URL。']
    : replacesKey
      ? [previous?.hasKey ? '保存时会用新 API Key 替换该接口已保存的 Key；新的 API Key 会以明文保存在本机配置文件中。' : '保存时会将该 API Key 以明文保存在本机配置文件中。']
      : previous
        ? ['该接口当前没有保存 API Key；本次不会新增。']
        : ['保存时不会自动新增本机 API Key；可稍后在模型服务设置中填写。']),
]

const summaryReferenceLines = (summaryReferences: readonly SummaryRouteReference[]): string[] =>
  summaryReferences.length
    ? [
        `警告：该 Provider ID 当前是 ${summaryReferences.length} 个模型摘要路由的目标；保存后这些摘要请求会解析到上述新端点：`,
        ...summaryReferences.map((reference) => `- ${escapedText(reference.provider)}/${escapedText(reference.model)} 的摘要目标 ${escapedText(reference.targetModel)}`),
      ]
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
    ? `允许添加模型接口「${escapedText(next.name)}」吗？`
    : credentialOnly
      ? `允许更新模型接口「${escapedText(next.name)}」的 API Key 吗？`
      : `允许修改模型接口「${escapedText(next.name)}」的端点、协议或摘要模型路由吗？`
  return {
    kind: 'model-endpoint',
    title: !previous ? '添加模型服务接口' : credentialOnly ? '修改模型接口 API Key' : '修改模型服务端点',
    message,
    detail: [
      ...providerEndpointLines(previous, next, summaryProviders, previousSummaryProviders),
      ...providerCredentialLines(previous, replacesKey),
      ...(references > 0 ? [`警告：该 Provider ID 当前被 ${references} 个已有任务或默认模型选择引用；保存或重新添加后，这些引用会解析到上述新端点。`] : []),
      ...summaryReferenceLines(summaryReferences),
      '',
      '端点、摘要模型路由或 API Key 变化可能把提示词、上下文或本机 API Key 发送到其他服务；删除后重新添加同名 ID 也属于端点变更。请核对完整 URL、协议与摘要路由。',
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
  message: `允许删除模型接口「${escapedText(provider.name)}」吗？`,
  detail: [
    `接口：${escapedText(provider.name)}（${escapedText(provider.id)}）`,
    `Base URL：${escapedText(provider.baseURL)}（${escapedText(provider.api)}）`,
    ...(references > 0 ? [`警告：该 Provider ID 被 ${references} 个已有任务或默认模型选择引用；删除后这些任务将无法请求模型，直到重新添加同名 ID（重新添加会再次要求可信确认）。`] : []),
    ...(summaryReferences.length
      ? [
          `警告：该 Provider ID 是 ${summaryReferences.length} 个模型摘要路由的目标；删除后这些摘要请求将失败，直到重新添加同名 ID：`,
          ...summaryReferences.map((reference) => `- ${escapedText(reference.provider)}/${escapedText(reference.model)} 的摘要目标 ${escapedText(reference.targetModel)}`),
        ]
      : []),
    '',
    '删除会移除本机保存的模型接口元数据，以及以明文保存在本机配置文件中的 API Key。',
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
  message: '允许把指定会话切换到其他模型服务端点吗？',
  detail: [
    `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
    `任务：${escapedText(input.taskId)} · 会话：${escapedText(input.conversationId)}`,
    `原模型：${input.previous ? `${escapedText(input.previous.provider)}/${escapedText(input.previous.model)} · ${escapedText(input.previous.baseURL ?? '（未知端点）')}（${escapedText(input.previous.api ?? '未知协议')}）` : '（未记录模型）'}`,
    ...(input.previous?.summary ? [`原摘要模型：${modelSummaryRouteText(input.previous.summary)}`] : []),
    `新模型：${escapedText(input.next.provider)}/${escapedText(input.next.model)} · ${escapedText(input.next.baseURL ?? '（未知端点）')}（${escapedText(input.next.api ?? '未知协议')}）`,
    ...(input.next.summary ? [`新摘要模型：${modelSummaryRouteText(input.next.summary)}`] : []),
    '',
    '切换端点后，此会话后续的提示词、工具结果与上下文会发送到新的服务；上下文压缩摘要会发送到上述摘要模型端点；请核对项目、会话与端点的真实意图。',
  ].join('\n'),
  confirmLabel: '确认切换模型端点',
  cancelLabel: '取消',
})
