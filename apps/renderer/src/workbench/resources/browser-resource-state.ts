/**
 * Module: renderer/workbench/resources/browser-resource-state
 * Responsibility: own browser view polling, operation state and screenshot preview identity.
 * Boundary: calls only authorized browser resource endpoints and resets state through keyed identity.
 */
import type { BrowserControl, BrowserImage, BrowserView } from '@workspace/shared/capabilities'
import type { ResourceScope } from '@workspace/shared/resources'
import { useRef, useState } from 'react'
import { useVisiblePolling } from '../../hooks/use-visible-polling.ts'
import { resourceFailureMessage } from './resource-state.ts'
import { desktopClient } from '../../app/clients/resources.ts'
import { settleAsync } from '../../app/async-result.ts'

interface BrowserOperationContext {
  scope: ResourceScope
  owner: string | undefined
  setBusy: (busy: boolean) => void
  setOperationError: (message: string) => void
}

const runBrowserOperation = async ({ setBusy, setOperationError }: Pick<BrowserOperationContext, 'setBusy' | 'setOperationError'>, fallback: string, run: () => Promise<void>): Promise<void> => {
  setBusy(true)
  setOperationError('')
  try {
    await run()
  } catch (failure: unknown) {
    setOperationError(resourceFailureMessage(failure, fallback))
  } finally {
    setBusy(false)
  }
}

const controlBrowser = async ({
  scope,
  owner,
  setBusy,
  setOperationError,
  action,
  setView,
  version,
}: BrowserOperationContext & {
  action: BrowserControl['action']
  setView: (view: BrowserView) => void
  version: { current: number }
}): Promise<void> =>
  runBrowserOperation({ setBusy, setOperationError }, '浏览器操作失败，请刷新浏览器状态后重试。', async () => {
    const next = await desktopClient.controlBrowser({ ...scope, ...(owner ? { owner } : {}), action })
    version.current++
    setView(next)
  })

const showBrowserImage = async ({
  scope,
  owner,
  setBusy,
  setOperationError,
  id,
  key,
  setPreview,
}: BrowserOperationContext & {
  id: string
  key: string
  setPreview: (preview: { id: string; key: string; image: BrowserImage }) => void
}): Promise<void> =>
  runBrowserOperation({ setBusy, setOperationError }, '浏览器截图读取失败，请重新截取或刷新。', async () => {
    setPreview({ id, key, image: await desktopClient.getBrowserImage({ ...scope, ...(owner ? { owner } : {}), id }) })
  })

const useBrowserViewPolling = ({
  scope,
  owner,
  key,
  visible,
  setView,
  setError,
}: {
  scope: ResourceScope
  owner: string | undefined
  key: string
  visible: boolean
  setView: (view: BrowserView) => void
  setError: (message: string) => void
}): { current: number } => {
  const { scopeId, generation, projectId, conversationId, taskId } = scope
  const version = useRef(0)
  useVisiblePolling(
    key,
    1500,
    async () => {
      const started = version.current
      const outcome = await settleAsync(() => desktopClient.getBrowserView({ scopeId, generation, projectId, conversationId, taskId, ...(owner ? { owner } : {}) }))
      return {
        started,
        next: outcome.ok ? outcome.value : undefined,
        error: outcome.ok ? undefined : resourceFailureMessage(outcome.error, '浏览器视图读取失败，请重试。'),
      }
    },
    (result) => {
      if (result.started !== version.current) return
      if (result.next) setView(result.next)
      else setError(result.error ?? '')
    },
    (failure) => setError(resourceFailureMessage(failure, '浏览器视图读取失败，请重试。')),
    visible,
  )
  return version
}

/** Poll one browser view by scoped identity and expose control, screenshot and refresh actions. */
export const useBrowserPanel = (
  scope: ResourceScope,
  owner: string | undefined,
  visible: boolean,
  identity: string,
): {
  view: BrowserView | null
  error: string
  busy: boolean
  preview: { id: string; key: string; image: BrowserImage } | null
  key: string
  control: (action: BrowserControl['action']) => Promise<void>
  showImage: (id: string) => Promise<void>
  refresh: () => void
} => {
  const [preview, setPreview] = useState<{ id: string; key: string; image: BrowserImage } | null>(null)
  const [snapshot, setSnapshot] = useState<{ key: string; view: BrowserView } | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null)
  const [operationFailure, setOperationFailure] = useState<{ key: string; message: string } | null>(null)
  const [refresh, setRefresh] = useState(0)
  const key = JSON.stringify([identity, refresh])
  const view = snapshot?.key === key ? snapshot.view : null
  const readError = failure?.key === key ? failure.message : ''
  const error = operationFailure?.key === identity && operationFailure.message ? operationFailure.message : readError
  const setError = (message: string): void => setFailure({ key, message })
  const setOperationError = (message: string): void => setOperationFailure({ key: identity, message })
  const setView = (view: BrowserView): void => {
    setSnapshot({ key, view })
    setError('')
  }
  const version = useBrowserViewPolling({ scope, owner, key, visible, setView, setError })
  const context = { scope, owner, setBusy, setOperationError }
  return {
    view,
    error,
    busy,
    preview,
    key,
    control: (action): Promise<void> => controlBrowser({ ...context, action, setView, version }),
    showImage: (id): Promise<void> => showBrowserImage({ ...context, id, key, setPreview }),
    refresh: (): void => setRefresh((value) => value + 1),
  }
}
