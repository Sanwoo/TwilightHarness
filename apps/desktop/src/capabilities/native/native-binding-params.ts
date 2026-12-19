/**
 * Module: capabilities/native/native-binding-params
 * Responsibility: native input validation, coordinate conversion, observation checks and result formatting.
 * Boundary: mutates only injected session caches; confirmation/approval belongs to app actions.
 */
import { type NativeResult, type NativeToolInput, NativeObservationSchema, NativeWindowSchema, normalizeNativeKeyChord } from '@workspace/shared/capabilities'
import { type JsonValue, parseDto, snapshotJsonValue } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import { Type } from 'typebox'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { captureSchema, type Observation, type Screenshot, type Selection, type Session } from './native-contracts.ts'
import type { NativeBindingContext, NativeBindingOptions } from './native-binding-contracts.ts'

/** Native tool inputs that address an already-selected app handle. */
export type SelectedNativeInput = Exclude<NativeToolInput, { method: 'getCapabilities' | 'listApps' | 'findApps' | 'getApp' }>
/** State observation input variant. */
export type StateNativeInput = Extract<NativeToolInput, { method: 'getState' }>
/** Screenshot input variant. */
export type ScreenshotNativeInput = Extract<NativeToolInput, { method: 'screenshot' }>

const requireSelectedObservation = (owner: Session, selected: Selection, input: SelectedNativeInput): Observation | undefined => {
  const observation = 'snapshotId' in input.params ? owner.observations.get(input.params.snapshotId) : undefined
  if ('snapshotId' in input.params && (!observation || observation.value.appHandle !== selected.appHandle || Date.now() - observation.time > 60000))
    throw new ToolExecutionError('STALE_SNAPSHOT', '观察已过期，请重新读取 AX 状态。')
  return observation
}

const validateObservationWindow = (observation: Observation | undefined, input: SelectedNativeInput): void => {
  const requestedWindow = 'windowId' in input.params ? input.params.windowId : undefined
  if (
    requestedWindow !== undefined &&
    input.method !== 'getState' &&
    (!observation?.value.windows.some((window) => window.windowId === requestedWindow) || (observation.value.windowId !== null && observation.value.windowId !== requestedWindow))
  )
    throw new ToolExecutionError('WINDOW_CHANGED', '窗口不属于最近观察，请重新读取。')
  if (input.method === 'typeText' || input.method === 'pressKey') {
    if (observation!.value.focusedWindowId !== input.params.windowId) throw new ToolExecutionError('WINDOW_CHANGED', '按键目标不是观察到的焦点窗口，请重新观察或明确选择前台操作。')
  }
}

const applyScreenshotCoordinates = (owner: Session, selected: Selection, input: SelectedNativeInput, params: Record<string, JsonValue>): void => {
  if (!('screenshotId' in input.params)) return
  const screenshot = owner.screenshots.get(input.params.screenshotId)
  if (!screenshot || screenshot.appHandle !== selected.appHandle || screenshot.snapshotId !== input.params.snapshotId || screenshot.value.windowId !== input.params.windowId)
    throw new ToolExecutionError('SCREENSHOT_REQUIRED', '坐标输入必须对应最近 AX 观察及该窗口的截图。')
  for (const [x, y] of input.method === 'drag'
    ? [
        ['fromX', 'fromY'],
        ['toX', 'toY'],
      ]
    : [['x', 'y']]) {
    const px = Number(params[x!]),
      py = Number(params[y!])
    if (px >= screenshot.value.pixelWidth || py >= screenshot.value.pixelHeight) throw new ToolExecutionError('INVALID_COORDINATE', '坐标超出截图像素范围。')
    params[x!] = (px * screenshot.value.bounds.width) / screenshot.value.pixelWidth
    params[y!] = (py * screenshot.value.bounds.height) / screenshot.value.pixelHeight
  }
  delete params.screenshotId
}

const applyNativeInputDefaults = (input: SelectedNativeInput, params: Record<string, JsonValue>): void => {
  delete params.reason
  if (input.method === 'getState') Object.assign(params, { maxElements: 2000, maxDepth: 25 })
  if (input.method === 'drag') Object.assign(params, { durationMs: 400, steps: 20 })
  if (input.method === 'pressKey') {
    try {
      Object.assign(params, normalizeNativeKeyChord(input.params.key, input.params.modifiers))
    } catch (error: unknown) {
      throw new ToolExecutionError('INVALID_ARGUMENT', error instanceof Error ? error.message : '组合键无效。')
    }
  }
  if (input.method === 'typeText' || input.method === 'pressKey') delete params.snapshotId
}

/** Validate observation and coordinate inputs, then fill fixed native defaults. */
export const prepareNativeParams = (owner: Session, selected: Selection, input: SelectedNativeInput): Record<string, JsonValue> => {
  const params: Record<string, JsonValue> = { ...input.params }
  const observation = requireSelectedObservation(owner, selected, input)
  validateObservationWindow(observation, input)
  applyScreenshotCoordinates(owner, selected, input, params)
  applyNativeInputDefaults(input, params)
  return params
}

/** Persist a getState observation into the session cache and return it to the model. */
export const formatNativeObservation = (owner: Session, selected: Selection, input: StateNativeInput, raw: JsonValue): NativeResult => {
  const state = parseDto(NativeObservationSchema, raw)
  if (state.appHandle !== selected.appHandle || state.pid !== selected.value.pid) throw new Error('原生观察身份不符。')
  owner.observations.forEach((old, key): void => {
    if (old.value.appHandle === state.appHandle && old.value.windowId === state.windowId) owner.observations.delete(key)
  })
  owner.screenshots.clear()
  owner.observations.set(state.snapshotId, { value: state, time: Date.now() })
  owner.view.observation = state
  return { method: input.method, value: snapshotJsonValue({ ...state, elements: [] }) }
}

/** Save a verified native screenshot through the authorized image store. */
export const captureNativeScreenshot = async (
  context: NativeBindingContext,
  binding: NativeBindingOptions,
  owner: Session,
  selected: Selection,
  input: ScreenshotNativeInput,
  raw: JsonValue,
  signal: AbortSignal,
): Promise<NativeResult> => {
  const image = parseDto(captureSchema, raw)
  if (image.windowId !== input.params.windowId) throw new Error('原生截图窗口身份不符。')
  const saveImages = binding.saveImages
  if (!saveImages) throw new Error('B07 图片存储不可用，请授予项目文件许可并使用支持图片的模型。')
  const { data: encoded, ...value } = image
  const data = Buffer.from(encoded, 'base64')
  if (data.toString('base64') !== encoded) throw new Error('原生截图编码无效。')
  const [ref] = await saveImages([{ data, mediaType: 'image/png', name: 'native-window.png' }])
  signal.throwIfAborted()
  if (!ref || !context.allowed(selected)) throw new Error('截图保存后应用许可已失效。')
  const screenshot: Screenshot = {
    id: randomUUID(),
    appHandle: selected.appHandle,
    snapshotId: input.params.snapshotId,
    value: { ...value, pixelWidth: ref.width, pixelHeight: ref.height },
    ref,
  }
  owner.screenshots.set(screenshot.id, screenshot)
  return {
    method: input.method,
    value: snapshotJsonValue({
      mimeType: value.mimeType,
      pixelWidth: ref.width,
      pixelHeight: ref.height,
      windowId: value.windowId,
      coordinateSpace: 'screenshot-pixels',
      windowBoundsPoints: value.bounds,
      screenshotId: screenshot.id,
      snapshotId: screenshot.snapshotId,
    }),
    screenshot: ref,
  }
}

/** Validate listWindows and action dispatch receipts. */
export const formatNativeActionResult = (owner: Session, input: SelectedNativeInput, raw: JsonValue): NativeResult => {
  if (input.method === 'listWindows') parseDto(Type.Array(NativeWindowSchema, { maxItems: 1000 }), raw)
  else {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.dispatched !== true || raw.verified !== false) throw new Error('原生动作未返回派发回执。')
    owner.observations.clear()
    owner.screenshots.clear()
    owner.view.observation = null
  }
  return { method: input.method, value: raw }
}
