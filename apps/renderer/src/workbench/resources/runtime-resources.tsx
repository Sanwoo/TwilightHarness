import type { RuntimeResources } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { useEffect, useEffectEvent, useRef, useState, type ReactElement } from 'react'
import { desktopClient, getDesktopBridge } from '../../app/clients/resources.ts'
import { settleAsync } from '../../app/async-result.ts'

type DiagnosticCode = NonNullable<RuntimeResources['diagnostic']>['code']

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
  missing: '可通过修复运行环境重新准备。',
  integrity: '若仍失败，请检查磁盘权限或重新安装应用。',
  incompatible: null,
  execution: '请检查磁盘空间或权限后重试。',
  cancelled: null,
}

const failureKey = (status: RuntimeResources | null): string | null => (status?.phase === 'failed' ? `${status.diagnostic?.code ?? 'failed'}:${status.diagnostic?.message ?? ''}` : null)

/** Global non-blocking built-in runtime health notice; only genuine failures interrupt the workspace. */
export const RuntimeResourcesBanner = (): ReactElement | null => {
  const [status, setStatus] = useState<RuntimeResources | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [requesting, setRequesting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const failureKeyRef = useRef<string | null>(null)
  const applyStatus = (next: RuntimeResources | null): void => {
    const nextKey = failureKey(next)
    if (next?.phase !== 'failed' || nextKey !== failureKeyRef.current) {
      setDismissed(null)
      setActionError(null)
    }
    failureKeyRef.current = nextKey
    setStatus(next)
  }
  const applyPushedStatus = useEffectEvent(applyStatus)
  useEffect((): (() => void) | undefined => {
    const bridge = getDesktopBridge()
    if (!bridge?.getRuntimeResources || !bridge.onRuntimeResourcesChanged) return
    let active = true
    let pushed = false
    const unsubscribe = bridge.onRuntimeResourcesChanged((next): void => {
      if (!active) return
      pushed = true
      applyPushedStatus(next)
    })
    void bridge.getRuntimeResources().then(
      (next): void => {
        if (active && !pushed) applyPushedStatus(next)
      },
      (): void => {},
    )
    return (): void => {
      active = false
      unsubscribe()
    }
  }, [])
  const prepare = async (): Promise<void> => {
    setRequesting(true)
    setActionError(null)
    const outcome = await settleAsync(() => desktopClient.prepareRuntimeResources())
    if (outcome.ok) applyStatus(outcome.value)
    else setActionError('无法启动运行环境准备，请稍后重试。')
    setRequesting(false)
  }
  const cancel = async (): Promise<void> => {
    setCancelling(true)
    setActionError(null)
    const outcome = await settleAsync(() => desktopClient.cancelRuntimeResources())
    if (outcome.ok) applyStatus(outcome.value)
    else setActionError('取消结果未确认，请稍后重试。')
    setCancelling(false)
  }
  if (!status) return null
  if (status.phase === 'preparing' || (requesting && status.phase === 'failed')) {
    return (
      <div role="status" className="workspace-alert">
        <span>
          正在准备内置运行环境…
          {status.progress ? ` ${status.progress}` : ''}
          {actionError ? ` ${actionError}` : null}
        </span>
        <Button variant="link" disabled={cancelling} aria-busy={cancelling} onClick={(): void => void cancel()}>
          {cancelling ? '正在取消…' : '取消准备'}
        </Button>
      </div>
    )
  }
  const key = failureKey(status)
  if (status.phase !== 'failed' || key === null || dismissed === key) return null
  const diagnostic = status.diagnostic
  const retryable = diagnostic?.retryable !== false
  const reason = diagnostic?.message ?? '内置运行环境准备失败。'
  const code = diagnostic?.code ?? 'execution'
  const guidance = retryable ? retryableGuidance[code] : failureGuidance[code]
  return (
    <div role="alert" className="workspace-alert">
      <span>
        {reason}
        {guidance && !reason.includes(guidance) ? ` ${guidance}` : null}
        {actionError ? ` ${actionError}` : null}
      </span>
      {retryable ? (
        <Button variant="link" disabled={requesting} aria-busy={requesting} onClick={(): void => void prepare()}>
          修复运行环境
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        onClick={(): void => {
          setDismissed(key)
          setActionError(null)
        }}
      >
        稍后处理
      </Button>
    </div>
  )
}
