import type { RuntimeResources } from '@workspace/shared/capabilities'
import { useEffect, useEffectEvent, useRef, useState, type ReactElement } from 'react'
import { useAppToasts } from '../../app/use-app-toasts.tsx'
import { settleAsync } from '../../app/async-result.ts'
import { desktopClient, getDesktopBridge } from '../../app/clients/resources.ts'
import { ipcErrorMessage } from '../../app/ipc-error.ts'

const runtimeToastId = 'runtime-resources'

const failureKey = (status: RuntimeResources | null): string | null => (status?.phase === 'failed' ? `${status.diagnostic?.code ?? 'failed'}:${status.diagnostic?.message ?? ''}` : null)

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
  const stateVersion = useRef(0)
  const prepareRequest = useRef(0)
  const cancelRequest = useRef(0)
  const { status, dismissed, actionError } = noticeState
  const applyStatus = (next: RuntimeResources | null): void => {
    stateVersion.current++
    if (next?.phase !== 'preparing') {
      setRequesting(false)
      setCancelling(false)
    }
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
    const request = ++prepareRequest.current
    let version = ++stateVersion.current
    setRequesting(true)
    setNoticeState((previous) => ({ ...previous, actionError: null }))
    const outcome = await settleAsync(() => {
      const pending = desktopClient.prepareRuntimeResources()
      // Pushes emitted synchronously while dispatching belong to this request and must not expire its own response.
      version = stateVersion.current
      return pending
    })
    if (request !== prepareRequest.current) return
    if (outcome.ok) {
      if (version === stateVersion.current) applyStatus(outcome.value)
    } else if (version === stateVersion.current) {
      setNoticeState((previous) => ({ ...previous, actionError: `运行环境修复未能启动：${ipcErrorMessage(outcome.error, '请稍后重试。')}` }))
    }
    setRequesting(false)
  }
  const cancel = async (): Promise<void> => {
    const request = ++cancelRequest.current
    let version = ++stateVersion.current
    setCancelling(true)
    setNoticeState((previous) => ({ ...previous, actionError: null }))
    const outcome = await settleAsync(() => {
      const pending = desktopClient.cancelRuntimeResources()
      // Pushes emitted synchronously while dispatching belong to this request and must not expire its own response.
      version = stateVersion.current
      return pending
    })
    if (request !== cancelRequest.current) return
    if (outcome.ok) {
      if (version === stateVersion.current) applyStatus(outcome.value)
    } else if (version === stateVersion.current) {
      setNoticeState((previous) => ({ ...previous, actionError: `取消运行环境准备失败：${ipcErrorMessage(outcome.error, '请稍后重试。')}` }))
    }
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
  const failed = status !== null && status.phase === 'failed' && key !== null && dismissed !== key ? status : null
  useAppToasts(
    status !== null && status.phase === 'preparing'
      ? [
          {
            id: runtimeToastId,
            role: 'status',
            tone: 'loading',
            message: `${status.progress || '正在准备运行环境…'}${actionError ? ` ${actionError}` : ''}`,
            actions: [
              {
                label: cancelling ? '正在取消…' : '取消准备',
                variant: 'ghost',
                disabled: cancelling,
                busy: cancelling,
                onClick: () => void cancel(),
              },
            ],
          },
        ]
      : failed
        ? [
            {
              id: runtimeToastId,
              role: 'alert',
              message: `${failed.diagnostic?.message ?? '运行环境准备失败。'}${actionError ? ` ${actionError}` : ''}`,
              actions:
                failed.diagnostic?.retryable !== false
                  ? [{ label: '修复', disabled: requesting, busy: requesting, onClick: () => void prepare() }]
                  : [
                      {
                        label: '稍后处理',
                        variant: 'ghost' as const,
                        onClick: () => {
                          setNoticeState((previous) => ({ ...previous, dismissed: key, actionError: null }))
                        },
                      },
                    ],
            },
          ]
        : [],
  )
  return null
}
