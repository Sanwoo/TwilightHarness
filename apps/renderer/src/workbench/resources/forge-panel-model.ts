/**
 * Module: renderer/workbench/resources/forge-panel-model
 * Responsibility: own Forge PR polling subscription, binding state, busy/error merge state and gated action intent.
 * Boundary: reads only local query bridge and authorized Forge endpoints; actions stay behind parent confirmation.
 */
import { QueryObserver } from '@tanstack/react-query'
import type { ForgeAction, ForgeMethod, ForgeScope, ForgeView } from '@workspace/shared/capabilities'
import type { ResourceScope } from '@workspace/shared/resources'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cancelInactiveLocalQuery, localQueries, localQueryKey, readLocalQuery, refreshLocalQuery } from '../../app/query-client.ts'
import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { useMergeState } from '../../hooks/use-merge-state.ts'
import { desktopClient } from '../../app/clients/resources.ts'

type ForgeOperationState = { error: string; busy: boolean }

/** Reactive Forge panel state plus actions exposed to the presentational panel. */
export interface ForgePanelModel {
  target: ForgeScope
  view: ForgeView | null
  readError: string
  reference: string
  setReference: (value: string) => void
  error: string
  busy: boolean
  publishView: (next: ForgeView) => void
  setConfirm: (action: ForgeAction | null) => void
  confirm: ForgeAction | null
  method: ForgeMethod
  setMethod: (method: ForgeMethod) => void
  binding: ForgeView['binding'] | undefined
  snapshot: ForgeView['snapshot'] | undefined
  run: (action: () => Promise<void>) => void
  bind: (value: string | null) => void
  requestAction: (action: 'ready' | 'merge') => void
}

const publishForgeView = ({
  next,
  lastBinding,
  update,
  setView,
}: {
  next: ForgeView
  lastBinding: { current: string | null }
  update: (update: Partial<ForgeOperationState>) => void
  setView: (view: ForgeView) => void
}): void => {
  const binding = next.binding?.id ?? null
  if (lastBinding.current !== binding) update({ error: '' })
  lastBinding.current = binding
  setView(next)
}

const useForgeWatch = ({
  target,
  visible,
  access,
  publishView,
  setView,
  setReadError,
}: {
  target: ForgeScope
  visible: boolean
  access: string
  publishView: (next: ForgeView) => void
  setView: (view: ForgeView | null) => void
  setReadError: (message: string) => void
}): void => {
  useEffect(() => {
    if (!visible) return
    const watchId = crypto.randomUUID()
    const queryKey = localQueryKey('forge', target, target.projectId, target.conversationId, access, watchId)
    const observer = new QueryObserver(localQueries, {
      queryKey,
      queryFn: ({ signal }): Promise<ForgeView> => readLocalQuery(signal, () => desktopClient.watchForge({ ...target, watchId, active: true })),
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
    const unsubscribe = desktopClient.onForgeChanged(read)
    const heartbeat = setInterval(read, 10000)
    return () => {
      clearInterval(heartbeat)
      unsubscribe()
      unobserve()
      observer.destroy()
      cancelInactiveLocalQuery(queryKey)
      void desktopClient.watchForge({ ...target, watchId, active: false }).catch(() => {})
    }
  }, [target, visible, access, publishView, setView, setReadError])
}

const forgeActionRequest = (
  target: ForgeScope,
  binding: ForgeView['binding'] | undefined,
  snapshot: ForgeView['snapshot'] | undefined,
  action: 'ready' | 'merge',
  method: ForgeMethod,
): ForgeAction | null => {
  if (!binding?.ref || !snapshot) return null
  return {
    ...target,
    bindingId: binding.id,
    requestId: crypto.randomUUID(),
    action,
    headSha: snapshot.headSha,
    ...(action === 'merge' ? { method: snapshot.methods.includes(method) ? method : snapshot.methods[0] } : {}),
  }
}

/** Retire retained PR content and pending actions together when their authority changes. */
export const useForgePanelModel = (scope: ResourceScope, visible: boolean, access: string): ForgePanelModel => {
  const target = useMemo(
    (): ForgeScope => ({ scopeId: scope.scopeId, generation: scope.generation, projectId: scope.projectId, conversationId: scope.conversationId }),
    [scope.scopeId, scope.generation, scope.projectId, scope.conversationId],
  )
  const [view, setView] = useState<ForgeView | null>(null)
  const [readError, setReadError] = useState('')
  const [reference, setReference] = useState('')
  const [{ error, busy }, update] = useMergeState((): ForgeOperationState => ({ error: '', busy: false }))
  const lastBinding = useRef<string | null>(null)
  const publishView = useCallback((next: ForgeView): void => publishForgeView({ next, lastBinding, update, setView }), [update])
  const [confirm, setConfirm] = useState<ForgeAction | null>(null)
  const [method, setMethod] = useState<ForgeMethod>('squash')
  const binding = view?.binding
  const snapshot = view?.snapshot
  useForgeWatch({ target, visible, access, publishView, setView, setReadError })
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
      publishView(await desktopClient.bindForge({ ...target, expectedBindingId: binding?.id ?? null, reference: value }))
      setReference('')
    })
  const requestAction = (action: 'ready' | 'merge'): void => {
    const request = forgeActionRequest(target, binding, snapshot, action, method)
    if (request) setConfirm(request)
  }
  return {
    target,
    view,
    readError,
    reference,
    setReference,
    error,
    busy,
    publishView,
    setConfirm,
    confirm,
    method,
    setMethod,
    binding,
    snapshot,
    run,
    bind,
    requestAction,
  }
}
