/**
 * Module: renderer/settings/model-settings-parts
 * Responsibility: saved provider inventory, model form actions, notices and removal confirmation.
 * Boundary: presentational provider controls; draft and mutation state live in model-settings-state.
 */
import type { ReactElement } from 'react'
import type { ModelProvider } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import { ConfirmAction } from '../app/confirm-action.tsx'

/** Saved provider list with counts, credential state, edit and delete actions. */
export const SavedProviderList = ({
  providers,
  onEdit,
  onRemove,
}: {
  providers: LocalSnapshot['models']['providers']
  onEdit: (id: string) => void
  onRemove: (provider: { id: string; name: string }) => void
}): ReactElement => (
  <>
    {providers.map((saved) => (
      <div key={saved.id} className="flex flex-wrap items-center gap-2 rounded-lg border p-3">
        <span className="min-w-0 flex-1 truncate">
          {saved.name} · {saved.catalog.models.length} 个模型 · {saved.hasKey ? '已配置 Key' : '未配置 Key'}
        </span>
        <Button type="button" variant="outline" onClick={(): void => onEdit(saved.id)}>
          编辑
        </Button>
        <Button type="button" variant="outline" onClick={(): void => onRemove({ id: saved.id, name: saved.name })}>
          删除
        </Button>
      </div>
    ))}
  </>
)

/** Add model, remote discovery, save and cancel edit actions for the provider form. */
export const ModelSettingsActions = ({
  provider,
  editing,
  onAdd,
  onDiscover,
  onCancel,
}: {
  provider: ModelProvider
  editing: boolean
  onAdd: () => void
  onDiscover: () => void
  onCancel: () => void
}): ReactElement => (
  <div className="flex flex-wrap gap-2">
    <Button type="button" variant="outline" onClick={onAdd}>
      添加模型
    </Button>
    <Button type="button" variant="outline" disabled={!provider.baseURL || !provider.id || provider.listing === false} onClick={onDiscover}>
      获取模型列表
    </Button>
    <Button disabled={provider.listing === false && !provider.models.length} type="submit">
      保存接口
    </Button>
    {editing ? (
      <Button type="button" variant="outline" onClick={onCancel}>
        取消编辑
      </Button>
    ) : null}
  </div>
)

/** Manual-model requirement, discovered catalog ids and mutation error alert. */
export const ModelSettingsNotices = ({ needsManualModel, discovered, message }: { needsManualModel: boolean; discovered: string[] | null; message: string }): ReactElement => (
  <>
    {needsManualModel ? <p className="text-muted-foreground text-sm">未使用远端目录时，请先添加一个模型。</p> : null}
    {discovered ? (
      <p role="status" className="text-muted-foreground text-sm break-words">
        远端目录：{discovered.length ? discovered.join('、') : '暂无模型'}。保存接口后自动同步。
      </p>
    ) : null}
    {message ? (
      <Alert variant="destructive">
        <AlertDescription>{message}</AlertDescription>
      </Alert>
    ) : null}
  </>
)

/** Confirmation dialog shown before deleting a saved model provider. */
export const RemoveProviderDialog = ({
  removing,
  onCancel,
  onConfirm,
}: {
  removing: { id: string; name: string } | null
  onCancel: () => void
  onConfirm: (id: string) => void
}): ReactElement | null => (removing ? <ConfirmAction title={`删除模型接口“${removing.name}”？`} confirm="删除接口" onCancel={onCancel} onConfirm={(): void => onConfirm(removing.id)} /> : null)
