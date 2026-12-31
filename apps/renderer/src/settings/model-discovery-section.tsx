/**
 * Module: renderer/settings/model-discovery-section
 * Responsibility: discovered-model status, model ids and manual-model secondary action.
 * Boundary: consumes discovery state; probing, saving and manual entries are owned by ModelProviderDialog.
 */
import type { ReactElement } from 'react'
import { Plus } from 'lucide-react'
import { Skeleton } from '@workspace/ui/components/skeleton'
import type { ModelDiscoveryState } from './model-discovery.ts'
import { DiscoveredModelList } from './model-discovery-list.tsx'
import { SettingsStatusLine, SettingsTextButton } from './settings-feedback.tsx'

const idleDiscoveryMessage = (discovery: ModelDiscoveryState, editing: boolean, endpointChanged: boolean): string => {
  if (!discovery.needsKey || !editing) return ''
  return endpointChanged ? '已修改 Base URL 或 API 协议，请输入 API Key 后获取模型列表。' : '已保存服务缺少 API Key，请输入 API Key 后获取模型列表。'
}

const DiscoverySkeleton = (): ReactElement => (
  <div className="model-discovery-skeleton" role="status" aria-busy="true" aria-label="正在获取模型列表">
    <Skeleton className="model-discovery-skeleton-line" aria-hidden="true" />
    <div className="model-discovery-skeleton-list" aria-hidden="true">
      <Skeleton className="model-discovery-skeleton-chip w-28" />
      <Skeleton className="model-discovery-skeleton-chip w-32" />
      <Skeleton className="model-discovery-skeleton-chip w-20" />
      <Skeleton className="model-discovery-skeleton-chip w-28" />
      <Skeleton className="model-discovery-skeleton-chip w-24" />
      <Skeleton className="model-discovery-skeleton-chip w-32" />
      <Skeleton className="model-discovery-skeleton-chip w-24" />
    </div>
  </div>
)

/** Model listing preview with explicit retry, full model ids and a secondary manual-add action. */
export const ModelDiscoverySection = ({
  discovery,
  editing,
  endpointChanged,
  locked,
  onManualAdd,
}: {
  discovery: ModelDiscoveryState
  editing: boolean
  endpointChanged: boolean
  locked: boolean
  onManualAdd: () => void
}): ReactElement => {
  const idleMessage = idleDiscoveryMessage(discovery, editing, endpointChanged)
  const showSkeleton = discovery.status === 'loading' || (discovery.status === 'idle' && discovery.canFetch)
  const buttonLabel = discovery.status === 'ready' ? '重新获取' : discovery.status === 'error' ? '重试' : '获取模型列表'
  return (
    <div className="model-discovery" aria-label="模型列表">
      <div className="settings-section-head">
        <h4 className="settings-section-title">模型列表</h4>
        <span className="settings-row-actions">
          <SettingsTextButton data-model-manual-add disabled={locked} onClick={onManualAdd}>
            <Plus aria-hidden="true" />
            手动添加模型
          </SettingsTextButton>
          <SettingsTextButton disabled={locked || !discovery.canFetch || discovery.status === 'loading'} onClick={discovery.refresh}>
            {buttonLabel}
          </SettingsTextButton>
        </span>
      </div>
      {showSkeleton ? (
        <DiscoverySkeleton />
      ) : discovery.status === 'ready' && discovery.models.length > 0 ? (
        <>
          <SettingsStatusLine>已发现 {discovery.models.length} 个模型，保存后可直接使用，无需手动配置。</SettingsStatusLine>
          <DiscoveredModelList key={discovery.models.join('\n')} models={discovery.models} />
        </>
      ) : discovery.status === 'ready' ? (
        <SettingsStatusLine error>接口未返回可用模型，请手动添加。</SettingsStatusLine>
      ) : discovery.status === 'error' ? (
        <SettingsStatusLine error>{discovery.error}</SettingsStatusLine>
      ) : idleMessage ? (
        <SettingsStatusLine>{idleMessage}</SettingsStatusLine>
      ) : null}
    </div>
  )
}
