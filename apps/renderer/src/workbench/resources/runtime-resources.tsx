import type { RuntimeResources } from '@workspace/shared/capabilities'
import { useEffect, useEffectEvent, useState, type ReactElement } from 'react'
import type { AppToastAction, AppToastSpec } from '../../app/app-toast.tsx'
import { useAppToasts } from '../../app/use-app-toasts.tsx'
import { settleAsync } from '../../app/async-result.ts'
import { desktopClient, getDesktopBridge } from '../../app/clients/resources.ts'

type DiagnosticCode = NonNullable<RuntimeResources['diagnostic']>['code']
type FailureNoticeOptions = {
  requesting: boolean
  actionError: string | null
  onRepair: () => void
  onLater: () => void
}

const runtimeToastId = 'runtime-resources'

const failureGuidance: Record<DiagnosticCode, string> = {
  not_prepared: '首次使用时会自动准备运行环境。',
  missing: '请重新安装应用，或检查安装资源是否完整。',
  integrity: '请检查磁盘权限或重新安装应用。',
  incompatible: '请重新安装与当前平台匹配的应用版本。',
  execution: '请检查磁盘空间或权限后重试。',
  cancelled: '可稍后重新准备运行环境。',
}

const retryableGuidance: Record<DiagnosticCode, string | null> = {
  not_prepared: null,
  missing: '可重新准备运行环境。',
  integrity: '若仍失败，请检查磁盘权限或重新安装应用。',
  incompatible: null,
  execution: '请检查磁盘空间或权限后重试。',
  cancelled: null,
}

const failureKey = (status: RuntimeResources | null): string | null => (status?.phase === 'failed' ? `${status.diagnostic?.code ?? 'failed'}:${status.diagnostic?.message ?? ''}` : null)

const failureNotice = (status: RuntimeResources, { requesting, actionError, onRepair, onLater }: FailureNoticeOptions): AppToastSpec => {
  const diagnostic = status.diagnostic
  const retryable = diagnostic?.retryable !== false
  const reason = diagnostic?.message ?? '内置运行环境准备失败。'
  const code = diagnostic?.code ?? 'execution'
  const guidance = retryable ? retryableGuidance[code] : failureGuidance[code]
  const actions: AppToastAction[] = [
    ...(retryable ? [{ label: '重新准备运行环境', disabled: requesting, busy: requesting, onClick: onRepair }] : []),
    { label: '稍后处理', variant: 'ghost' as const, onClick: onLater },
  ]
  return {
    id: runtimeToastId,
    role: 'alert',
    message: `${reason}${guidance && !reason.includes(guidance) ? ` ${guidance}` : ''}${actionError ? ` ${actionError}` : ''}`,
    actions,
  }
}

const preparingNotice = (status: RuntimeResources, cancelling: boolean, actionError: string | null, onCancel: () => void): AppToastSpec => ({
  id: runtimeToastId,
  role: 'status',
  tone: 'loading',
  message: `${status.progress || '正在准备内置运行环境…'}${actionError ? ` ${actionError}` : ''}`,
  actions: [
    {
      label: cancelling ? '正在取消…' : '取消准备',
      variant: 'ghost',
      disabled: cancelling,
      busy: cancelling,
      onClick: onCancel,
    },
  ],
})

interface RuntimeNoticeState {
  status: RuntimeResources | null
  failureKey: string | null
  dismissed: string | null
  actionError: string | null
}

const initialNoticeState = (): RuntimeNoticeState => ({ status: null, failureKey: null, dismissed: null, actionError: null })

/** Global non-blocking built-in runtime health toast; startup self-check stays silent unless the runtime is preparing or failed. */
export const RuntimeResourcesToast = (): ReactElement | null => {
  const [noticeState, setNoticeState] = useState<RuntimeNoticeState>(initialNoticeState)
  const [requesting, setRequesting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const { status, dismissed, actionError } = noticeState
  const applyStatus = (next: RuntimeResources | null): void => {
    const nextKey = failureKey(next)
    setNoticeState((previous) => {
      const keepFailure = next?.phase === 'failed' && nextKey === previous.failureKey
      return {
        status: next,
        failureKey: nextKey,
        dismissed: keepFailure ? previous.dismissed : null,
        actionError: keepFailure ? previous.actionError : null,
      }
    })
  }
  const applyPushedStatus = useEffectEvent(applyStatus)
  const prepare = async (): Promise<void> => {
    setRequesting(true)
    setNoticeState((previous) => ({ ...previous, actionError: null }))
    const outcome = await settleAsync(() => desktopClient.prepareRuntimeResources())
    if (outcome.ok) applyStatus(outcome.value)
    else setNoticeState((previous) => ({ ...previous, actionError: '无法启动运行环境准备，请稍后重试。' }))
    setRequesting(false)
  }
  const cancel = async (): Promise<void> => {
    setCancelling(true)
    setNoticeState((previous) => ({ ...previous, actionError: null }))
    const outcome = await settleAsync(() => desktopClient.cancelRuntimeResources())
    if (outcome.ok) applyStatus(outcome.value)
    else setNoticeState((previous) => ({ ...previous, actionError: '取消结果未确认，请稍后重试。' }))
    setCancelling(false)
  }
  useEffect((): (() => void) | undefined => {
    const bridge = getDesktopBridge()
    if (!bridge?.getRuntimeResources || !bridge.onRuntimeResourcesChanged) return
    let active = true
    let pushed = false
    void bridge.getRuntimeResources().then(
      (next): void => {
        if (active && !pushed) applyPushedStatus(next)
      },
      (): void => {
        if (active && !pushed) applyPushedStatus(null)
      },
    )
    const unsubscribe = bridge.onRuntimeResourcesChanged((next): void => {
      if (!active) return
      pushed = true
      applyPushedStatus(next)
    })
    return (): void => {
      active = false
      unsubscribe()
    }
  }, [])
  const key = failureKey(status)
  const preparing = status !== null && (status.phase === 'preparing' || (requesting && status.phase === 'failed'))
  const failed = status !== null && !preparing && status.phase === 'failed' && key !== null && dismissed !== key ? status : null
  const notice =
    preparing && status
      ? preparingNotice(status, cancelling, actionError, () => void cancel())
      : failed
        ? failureNotice(failed, {
            requesting,
            actionError,
            onRepair: () => void prepare(),
            onLater: () => {
              setNoticeState((previous) => ({ ...previous, dismissed: key, actionError: null }))
            },
          })
        : null
  useAppToasts(notice ? [notice] : [])
  return null
}
