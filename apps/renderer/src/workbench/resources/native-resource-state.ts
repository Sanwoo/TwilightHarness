/** Native AX session state, screenshot loading and action dispatch for the native resource panel. */

import { useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import type { NativeSessionView, NativeToolInput } from '@workspace/shared/capabilities'
import type { ResourceScope } from '@workspace/shared/resources'
import { desktopClient } from '../../app/clients/resources.ts'
import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { settleAsync } from '../../app/async-result.ts'

/** Action labels for the native AX operation selector. */
export const nativeActions = {
  setValue: '设置 AX 控件值',
  click: 'AX 点击',
  typeText: '输入文字',
  pressKey: '按键组合',
  performSecondaryAction: 'AX 动作',
  coordinateClick: '截图坐标点击',
  scroll: '滚动',
  drag: '拖动',
  show: '显示窗口',
  activate: '请求前台',
} as const

/** Native action keys supported by the panel. */
export type NativeAction = keyof typeof nativeActions

const useNativeSession = (scope: ResourceScope, visible: boolean) => {
  const [view, setView] = useState<NativeSessionView | null>(null)
  const [readError, setReadError] = useState('')
  const sequence = useRef({ value: 0 })
  useEffect(() => {
    if (!visible) return
    let active = true
    const reads = sequence.current
    const refresh = (): void => {
      const id = ++reads.value
      void desktopClient
        .getNativeView(scope)
        .then((next): void => {
          if (active && id === reads.value) {
            setView(next)
            setReadError('')
          }
        })
        .catch((error: unknown): void => {
          if (active && id === reads.value) setReadError(ipcErrorMessage(error, '读取本机会话资源视图失败，请重试。'))
        })
    }
    const unsubscribe = desktopClient.onNativeChanged(refresh)
    refresh()
    return (): void => {
      active = false
      reads.value++
      unsubscribe()
    }
  }, [scope, visible])
  return { view, setView, readError, setReadError, sequence }
}

const nextNativeRead = (sequence: { current: { value: number } }): number => ++sequence.current.value
const isNativeReadCurrent = (sequence: { current: { value: number } }, id: number): boolean => id === sequence.current.value

const useNativeCommand = (scope: ResourceScope, session: ReturnType<typeof useNativeSession>, setWindowId: (value: string) => void) => {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { setView, setReadError, sequence } = session
  const run = async (input: NativeToolInput): Promise<void> => {
    setBusy(true)
    setError('')
    const outcome = await settleAsync(() => desktopClient.executeNative({ scope, input }))
    if (outcome.ok) {
      if (input.method === 'getApp') setWindowId('')
    } else {
      setError(ipcErrorMessage(outcome.error, '原生操作失败，请刷新后重试。'))
      if (input.method === 'getState') setWindowId('')
    }
    const id = nextNativeRead(sequence)
    const viewOutcome = await settleAsync(() => desktopClient.getNativeView(scope))
    if (isNativeReadCurrent(sequence, id)) {
      if (viewOutcome.ok) {
        setView(viewOutcome.value)
        setReadError('')
      } else {
        setReadError(ipcErrorMessage(viewOutcome.error, '读取本机会话资源视图失败，请刷新后重试。'))
      }
    }
    setBusy(false)
  }
  return { busy, error, setError, run }
}

const useNativeImage = (scope: ResourceScope, visible: boolean, view: NativeSessionView | null) => {
  const [image, setImage] = useState<{ key: string; src: string; loaded: boolean; error: string } | null>(null)
  const ref = view?.lastResult?.screenshot
  const imageKey = JSON.stringify([scope, ref, view?.observation?.snapshotId])
  const currentImage = image?.key === imageKey ? image : null
  const loadImage = useEffectEvent((isActive: () => boolean): void => {
    if (!visible || !ref) return
    void desktopClient
      .getNativeImage({ scope, ref })
      .then((value): void => {
        if (isActive()) setImage({ key: imageKey, src: `data:${value.mediaType};base64,${value.data}`, loaded: false, error: '' })
      })
      .catch((): void => {
        if (isActive()) setImage({ key: imageKey, src: '', loaded: false, error: '截图读取失败，请重新截取窗口。' })
      })
  })
  useEffect(() => {
    let active = true
    loadImage(() => active)
    return (): void => {
      active = false
    }
  }, [imageKey, visible])
  return { image, setImage, imageKey, currentImage }
}

const elementNativeInput = (action: NativeAction, params: { appHandle: string; snapshotId: string }, element: string, text: string): NativeToolInput | null => {
  if (action === 'setValue') return { method: 'setValue', params: { ...params, elementIndex: Number(element), value: text } }
  if (action === 'click') return { method: 'click', params: { ...params, elementIndex: Number(element) } }
  if (action === 'performSecondaryAction') return { method: 'performSecondaryAction', params: { ...params, elementIndex: Number(element), action: text } }
  return null
}

const windowNativeInput = (action: NativeAction, params: { appHandle: string; snapshotId: string }, selectedWindow: number | undefined, text: string): NativeToolInput | null => {
  if (action === 'typeText' && selectedWindow) return { method: 'typeText', params: { ...params, windowId: selectedWindow, text } }
  if (action === 'pressKey' && selectedWindow) return { method: 'pressKey', params: { ...params, windowId: selectedWindow, key: text } }
  if (action === 'activate') return { method: 'activate', params: { ...params, reason: text } }
  if (action === 'show') return { method: 'show', params: { ...params, ...(selectedWindow ? { windowId: selectedWindow } : {}) } }
  return null
}

const pointerNativeInput = (
  action: NativeAction,
  position: { appHandle: string; snapshotId: string; windowId: number; screenshotId: string },
  point: { x: string; y: string },
  target: { x: string; y: string },
): NativeToolInput | null => {
  if (action === 'coordinateClick') return { method: 'click', params: { ...position, x: Number(point.x), y: Number(point.y) } }
  if (action === 'scroll') return { method: 'scroll', params: { ...position, x: Number(point.x), y: Number(point.y), deltaLinesX: Number(target.x), deltaLinesY: Number(target.y) } }
  if (action === 'drag') return { method: 'drag', params: { ...position, fromX: Number(point.x), fromY: Number(point.y), toX: Number(target.x), toY: Number(target.y) } }
  return null
}

/** Compose fetch, image, command and form state for one native resource panel. */
export const useNativeResourceController = ({ scope, visible }: { scope: ResourceScope; visible: boolean }) => {
  const id = useId()
  const [selector, setSelector] = useState('')
  const [windowId, setWindowId] = useState('')
  const [action, setAction] = useState<NativeAction>('setValue')
  const [element, setElement] = useState('0')
  const [text, setText] = useState('')
  const [point, setPoint] = useState({ x: '0', y: '0' })
  const [target, setTarget] = useState({ x: '0', y: '0' })
  const session = useNativeSession(scope, visible)
  const command = useNativeCommand(scope, session, setWindowId)
  const image = useNativeImage(scope, visible, session.view)
  const observed = session.view?.observation
  const windowStillObserved = observed?.windows.some((row) => row.windowId === Number(windowId))
  const selectedWindow = windowStillObserved ? Number(windowId) : (observed?.windowId ?? observed?.focusedWindowId ?? observed?.windows[0]?.windowId)
  const appHandle = session.view?.appHandle
  const coordinate = ['coordinateClick', 'scroll', 'drag'].includes(action)
  const screenshot = session.view?.lastResult?.value
  const screenshotId = screenshot && typeof screenshot === 'object' && !Array.isArray(screenshot) && typeof screenshot.screenshotId === 'string' ? screenshot.screenshotId : undefined
  const perform = (): void => {
    if (!appHandle || !observed || (coordinate && !image.currentImage?.loaded)) return
    const params = { appHandle, snapshotId: observed.snapshotId }
    const input =
      elementNativeInput(action, params, element, text) ??
      windowNativeInput(action, params, selectedWindow, text) ??
      (selectedWindow && screenshotId ? pointerNativeInput(action, { ...params, windowId: selectedWindow, screenshotId }, point, target) : null)
    if (input) void command.run(input)
  }
  return {
    id,
    scope,
    visible,
    ...session,
    ...command,
    ...image,
    selector,
    setSelector,
    windowId,
    setWindowId,
    action,
    setAction,
    element,
    setElement,
    text,
    setText,
    point,
    setPoint,
    target,
    setTarget,
    observed,
    windowStillObserved,
    selectedWindow,
    appHandle,
    coordinate,
    screenshotId,
    perform,
  }
}

/** Complete controller state consumed by the native resource panel and sections. */
export type NativeResourceController = ReturnType<typeof useNativeResourceController>
