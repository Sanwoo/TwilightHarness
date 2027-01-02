/**
 * Module: renderer/workbench/resources/forge-panel-view
 * Responsibility: compose the GitHub PR panel surfaces from the Forge model without owning subscriptions.
 * Boundary: renders facts and forwards user actions to the model; main confirms gated mutations.
 */
import { forgeReferenceUrl, type ForgeView } from '@workspace/shared/capabilities'
import type { ResourceScope } from '@workspace/shared/resources'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Skeleton } from '@workspace/ui/components/skeleton'
import type { ReactElement } from 'react'
import { ForgeConfirmDialog } from './forge-confirm-dialog.tsx'
import { ForgeDiffBrowser } from './forge-diff-browser.tsx'
import { ForgeSnapshotSummary } from './forge-snapshot-summary.tsx'
import { desktopClient } from '../../app/clients/resources.ts'
import type { ForgePanelModel } from './forge-panel-model.ts'

const forgeActionLabels: Record<'ready' | 'merge', string> = { ready: '标记 Ready', merge: '合并 PR' }

const forgeActionOutcomeLabels: Record<NonNullable<ForgeView['action']>['outcome'], string> = {
  pending: '执行中，结果待确认',
  succeeded: '已成功',
  failed: '失败',
  unknown: '结果未知，请刷新确认',
  stale: '已过期，未按旧状态执行',
  denied: '已拒绝',
}

const ForgeHeader = ({ view, busy, onRefresh }: { view: ForgeView | null; busy: boolean; onRefresh: () => void }): ReactElement => (
  <div className="flex flex-wrap items-center justify-between gap-2">
    <h3 className="font-medium">GitHub PR</h3>
    <Button size="sm" variant="outline" disabled={busy || !view || view.refreshing} onClick={onRefresh}>
      刷新 PR
    </Button>
  </div>
)

const ForgeReferenceForm = ({
  scope,
  reference,
  busy,
  view,
  binding,
  onReference,
  onBind,
}: {
  scope: ResourceScope
  reference: string
  busy: boolean
  view: ForgeView | null
  binding: ForgeView['binding'] | undefined
  onReference: (value: string) => void
  onBind: (value: string | null) => void
}): ReactElement => (
  <form
    className="flex flex-wrap items-end gap-2"
    onSubmit={(event) => {
      event.preventDefault()
      onBind(reference)
    }}
  >
    <FieldGroup className="min-w-0 flex-[1_1_240px]">
      <Field>
        <FieldLabel htmlFor={`forge-ref-${scope.conversationId}`}>PR URL 或编号</FieldLabel>
        <Input
          id={`forge-ref-${scope.conversationId}`}
          value={reference}
          onChange={(event) => onReference(event.target.value)}
          placeholder="https://github.com/owner/repo/pull/123"
          maxLength={4096}
          disabled={busy}
        />
      </Field>
    </FieldGroup>
    <Button type="submit" size="sm" disabled={busy || !reference.trim() || !view}>
      绑定 PR
    </Button>
    {binding?.ref ? (
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => onBind(null)}>
        解绑
      </Button>
    ) : null}
  </form>
)

const ForgeCandidates = ({
  view,
  binding,
  busy,
  bind,
}: {
  view: ForgeView | null
  binding: ForgeView['binding'] | undefined
  busy: boolean
  bind: (value: string | null) => void
}): ReactElement | null =>
  view?.candidates.length && !binding?.ref ? (
    <div className="flex flex-wrap gap-2">
      {view.candidates.map((ref) => (
        <Button key={ref.number} size="sm" variant="outline" disabled={busy} onClick={() => bind(forgeReferenceUrl(ref))}>
          绑定 #{ref.number}
        </Button>
      ))}
    </div>
  ) : null

const ForgeNotices = ({
  view,
  binding,
  busy,
  error,
  readError,
}: {
  view: ForgeView | null
  binding: ForgeView['binding'] | undefined
  busy: boolean
  error: string
  readError: string
}): ReactElement => {
  const initialLoading = !view && !error && !readError
  return (
    <>
      {binding?.ref ? <p className="break-all">已绑定 {forgeReferenceUrl(binding.ref)}</p> : <p>此 Session 尚未绑定 PR。</p>}
      {view?.updatedAt ? <p className="text-muted-foreground text-xs">最近观察 {new Date(view.updatedAt).toLocaleString()}</p> : null}
      {initialLoading ? (
        <div role="status" aria-label="正在读取 PR 状态…" aria-busy="true" className="flex flex-col gap-2">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : busy ? (
        <p role="status" className="text-muted-foreground text-xs">
          正在更新 PR 状态…
        </p>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {readError ? <p role="alert">{readError}</p> : null}
      {view?.error ? (
        <p role="alert">
          {view.error.message}（{view.error.code}）
        </p>
      ) : null}
      {view?.action ? (
        <div role="status" className="rounded-md border p-3">
          <p>
            {forgeActionLabels[view.action.action]} · {forgeActionOutcomeLabels[view.action.outcome]}
          </p>
          <p>{view.action.message}</p>
        </div>
      ) : null}
    </>
  )
}

/** Render the Forge PR panel sections and route confirmations through the model's gated run wrapper. */
export const ForgePanelContent = ({ scope, model }: { scope: ResourceScope; model: ForgePanelModel }): ReactElement => (
  <section aria-label="GitHub PR" aria-busy={model.busy || model.view?.refreshing || false} className="flex min-w-0 flex-col gap-4 text-sm">
    <ForgeHeader
      view={model.view}
      busy={model.busy}
      onRefresh={(): void => {
        model.run(async () => {
          model.publishView(await desktopClient.refreshForge(model.target))
        })
      }}
    />
    <p className="text-muted-foreground text-xs break-all">
      {model.view?.repository ? `${model.view.repository.host}/${model.view.repository.owner}/${model.view.repository.name} · ${model.view.branch ?? 'detached HEAD'}` : '读取当前会话 Git 目录'}
    </p>
    <ForgeReferenceForm scope={scope} reference={model.reference} busy={model.busy} view={model.view} binding={model.binding} onReference={model.setReference} onBind={model.bind} />
    <ForgeCandidates view={model.view} binding={model.binding} busy={model.busy} bind={model.bind} />
    <ForgeNotices view={model.view} binding={model.binding} busy={model.busy || Boolean(model.view?.refreshing)} error={model.error} readError={model.readError} />
    {model.snapshot ? (
      <>
        <ForgeSnapshotSummary
          snapshot={model.snapshot}
          operationError={model.view?.operationError}
          busy={model.busy}
          method={model.method}
          onMethodChange={model.setMethod}
          onRequestAction={model.requestAction}
        />
        <ForgeDiffBrowser target={model.target} bindingId={model.binding!.id} snapshot={model.snapshot} busy={model.busy} run={model.run} />
      </>
    ) : null}
    <ForgeConfirmDialog
      confirm={model.confirm}
      binding={model.binding}
      snapshot={model.snapshot}
      busy={model.busy}
      onClose={(): void => model.setConfirm(null)}
      onConfirm={(input) =>
        model.run(async () => {
          model.publishView(await desktopClient.actForge(input))
        })
      }
    />
  </section>
)
