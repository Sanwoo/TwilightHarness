import { QueryObserver } from '@tanstack/react-query'
import { forgeReferenceUrl, type ForgeAction, type ForgeMethod, type ForgeScope, type ForgeView } from '@workspace/shared/capabilities'
import { type ResourceScope } from '@workspace/shared/resources'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { cancelInactiveLocalQuery, localQueries, localQueryKey, readLocalQuery, refreshLocalQuery } from '../../app/query-client.ts'
import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { useMergeState } from '../../hooks/use-merge-state.ts'
import { useResourceAccess } from './resource-catalog.ts'
import { ForgeConfirmDialog } from './forge-confirm-dialog.tsx'
import { ForgeDiffBrowser } from './forge-diff-browser.tsx'
import { ForgeSnapshotSummary } from './forge-snapshot-summary.tsx'

/** A static resource slot owns its subscription only while visible; no model request is used for polling. */
export const ForgePanel = ({ scope, visible }: { scope: ResourceScope; visible: boolean }): ReactElement => {
  const access = useResourceAccess(scope.projectId)
  return <ForgePanelView key={JSON.stringify([scope.scopeId, scope.generation, scope.projectId, scope.conversationId, access])} scope={scope} visible={visible} access={access} />
}

/** Retire retained PR content and pending actions together when their authority changes. */
const ForgePanelView = ({ scope, visible, access }: { scope: ResourceScope; visible: boolean; access: string }): ReactElement => {
  const target = useMemo(
    (): ForgeScope => ({ scopeId: scope.scopeId, generation: scope.generation, projectId: scope.projectId, conversationId: scope.conversationId }),
    [scope.scopeId, scope.generation, scope.projectId, scope.conversationId],
  )
  const [view, setView] = useState<ForgeView | null>(null)
  const [readError, setReadError] = useState('')
  const [reference, setReference] = useState('')
  const [{ error, busy }, update] = useMergeState(() => ({ error: '', busy: false }))
  const lastBinding = useRef<string | null>(null)
  const publishView = useCallback(
    (next: ForgeView): void => {
      const binding = next.binding?.id ?? null
      if (lastBinding.current !== binding) update({ error: '' })
      lastBinding.current = binding
      setView(next)
    },
    [update],
  )
  const [confirm, setConfirm] = useState<ForgeAction | null>(null)
  const [method, setMethod] = useState<ForgeMethod>('squash')
  const binding = view?.binding
  const snapshot = view?.snapshot
  useEffect(() => {
    if (!visible) return
    const watchId = crypto.randomUUID()
    const queryKey = localQueryKey('forge', target, target.projectId, target.conversationId, access, watchId)
    const observer = new QueryObserver(localQueries, {
      queryKey,
      queryFn: ({ signal }): Promise<ForgeView> => readLocalQuery(signal, () => window.harness!.watchForge({ ...target, watchId, active: true })),
      // Fetch/stale notices must not republish cached data over an explicit operation's result.
      notifyOnChangeProps: ['data', 'error', 'dataUpdatedAt', 'errorUpdatedAt'],
    })
    const unobserve = observer.subscribe((result): void => {
      if (result.isSuccess) {
        publishView(result.data)
        setReadError('')
      } else if (result.isError) {
        setView(null)
        setReadError(ipcErrorMessage(result.error, 'Forge 请求未完成，请刷新。'))
      }
    })
    const read = (): void => refreshLocalQuery(observer.getCurrentQuery())
    const unsubscribe = window.harness!.onForgeChanged(read)
    const heartbeat = setInterval(read, 10000)
    return () => {
      clearInterval(heartbeat)
      unsubscribe()
      unobserve()
      observer.destroy()
      cancelInactiveLocalQuery(queryKey)
      void window.harness!.watchForge({ ...target, watchId, active: false }).catch(() => {})
    }
  }, [target, visible, access, publishView])
  const run = (action: () => Promise<void>): void => {
    const binding = lastBinding.current
    update({ busy: true, error: '' })
    void action()
      .catch((error: unknown) => {
        if (binding === lastBinding.current) update({ error: ipcErrorMessage(error, 'Forge 请求未完成，请刷新。') })
      })
      .finally(() => update({ busy: false }))
  }
  const bind = (value: string | null): void =>
    run(async () => {
      publishView(await window.harness!.bindForge({ ...target, expectedBindingId: binding?.id ?? null, reference: value }))
      setReference('')
    })
  const requestAction = (action: 'ready' | 'merge'): void => {
    if (!binding?.ref || !snapshot) return
    setConfirm({
      ...target,
      bindingId: binding.id,
      requestId: crypto.randomUUID(),
      action,
      headSha: snapshot.headSha,
      ...(action === 'merge' ? { method: snapshot.methods.includes(method) ? method : snapshot.methods[0] } : {}),
    })
  }
  return (
    <section aria-label="GitHub PR" className="flex min-w-0 flex-col gap-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">GitHub PR</h3>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !view || view.refreshing}
          onClick={() =>
            run(async () => {
              publishView(await window.harness!.refreshForge(target))
            })
          }
        >
          刷新 PR
        </Button>
      </div>
      <p className="text-muted-foreground text-xs break-all">
        {view?.repository ? `${view.repository.host}/${view.repository.owner}/${view.repository.name} · ${view.branch ?? 'detached HEAD'}` : '读取当前会话 Git 目录'}
      </p>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          bind(reference)
        }}
      >
        <FieldGroup className="min-w-0 flex-[1_1_240px]">
          <Field>
            <FieldLabel htmlFor={`forge-ref-${scope.conversationId}`}>PR URL 或编号</FieldLabel>
            <Input
              id={`forge-ref-${scope.conversationId}`}
              value={reference}
              onChange={(event) => setReference(event.target.value)}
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
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => bind(null)}>
            解绑
          </Button>
        ) : null}
      </form>
      {view?.candidates.length && !binding?.ref ? (
        <div className="flex flex-wrap gap-2">
          {view.candidates.map((ref) => (
            <Button key={ref.number} size="sm" variant="outline" disabled={busy} onClick={() => bind(forgeReferenceUrl(ref))}>
              绑定 #{ref.number}
            </Button>
          ))}
        </div>
      ) : null}
      {binding?.ref ? <p className="break-all">已绑定 {forgeReferenceUrl(binding.ref)}</p> : <p>此 Session 尚未绑定 PR。</p>}
      {view?.updatedAt ? <p className="text-muted-foreground text-xs">最近观察 {new Date(view.updatedAt).toLocaleString()}</p> : null}
      {view?.refreshing || busy ? <p role="status">正在读取或执行…</p> : null}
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
            {view.action.action} · {view.action.outcome === 'pending' ? '结果尚未确认' : view.action.outcome}
          </p>
          <p>{view.action.message}</p>
        </div>
      ) : null}
      {snapshot ? (
        <>
          <ForgeSnapshotSummary snapshot={snapshot} operationError={view?.operationError} busy={busy} method={method} onMethodChange={setMethod} onRequestAction={requestAction} />
          <ForgeDiffBrowser target={target} bindingId={binding!.id} snapshot={snapshot} busy={busy} run={run} />
        </>
      ) : null}
      <ForgeConfirmDialog
        confirm={confirm}
        binding={binding}
        snapshot={snapshot}
        busy={busy}
        onClose={() => setConfirm(null)}
        onConfirm={(input) =>
          run(async () => {
            publishView(await window.harness!.actForge(input))
          })
        }
      />
    </section>
  )
}
