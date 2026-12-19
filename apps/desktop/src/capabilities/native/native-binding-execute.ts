/**
 * Module: capabilities/native/native-binding-execute
 * Responsibility: serialized native tool execution dispatch, approval checks and effect-unknown handling.
 * Boundary: mutates only injected session state and reads persisted permissions; app actions own confirmation.
 */
import { type NativeResult, type NativeToolInput, NativeToolInputSchema } from '@workspace/shared/capabilities'
import { JsonValueSchema, type JsonValue, parseDto, snapshotJsonValue } from '@workspace/shared/common'
import { Type } from 'typebox'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { exact, osSchema } from './native-contracts.ts'
import type { Session } from './native-contracts.ts'
import type { NativeBindingContext, NativeBindingOptions, NativeBindingState, NativeDispatchState } from './native-binding-contracts.ts'
import { captureNativeScreenshot, formatNativeActionResult, formatNativeObservation, prepareNativeParams, type SelectedNativeInput } from './native-binding-params.ts'

type GetAppNativeInput = Extract<NativeToolInput, { method: 'getApp' }>
type ListingNativeInput = Extract<NativeToolInput, { method: 'listApps' | 'findApps' }>

const readNativeCapabilities = async (owner: Session, signal: AbortSignal): Promise<NativeResult> => {
  const capabilities = parseDto(Type.Record(Type.String(), JsonValueSchema), await owner.runtime.request('getCapabilities', {}, signal))
  return {
    method: 'getCapabilities',
    value: { ...capabilities, coordinateSpace: 'screenshot-pixels', methods: [...new Set(NativeToolInputSchema.anyOf.map((variant) => variant.properties.method.const))] },
  }
}

const listNativeApps = async (context: NativeBindingContext, input: ListingNativeInput): Promise<NativeResult> => ({
  method: input.method,
  value: await context.discover(input.method === 'findApps' ? input.params.query : undefined),
})

const executeGetApp = async (
  context: NativeBindingContext,
  binding: NativeBindingOptions,
  state: NativeBindingState,
  owner: Session,
  signal: AbortSignal,
  input: GetAppNativeInput,
  dispatch: NativeDispatchState,
): Promise<NativeResult> => {
  const selected = state.prepared ?? (await context.select(owner, input.params.selector, signal))
  const saved = context.store.select((current) => current.applications[selected.value.identity.id])
  if (selected.session !== owner || selected.revoked !== (saved?.revoked ?? 0) || context.blocked.has(selected.value.identity.id))
    throw new ToolExecutionError('APP_ACCESS_REVOKED', '应用许可已改变，请重新选择。')
  // Only operation approval-approved model execution reaches this branch without a saved grant.
  if (!context.allowed(selected)) {
    if (!binding.approvedSelection || !state.prepared) throw new ToolExecutionError('APP_ACCESS_REQUIRED', '请先在本机权限页明确授予此应用访问许可。')
  }
  // Persistent consent also records its Session use so revocation retains the refusal.
  if (saved?.sessions[binding.sessionId] !== 'allow') {
    await context.save(selected.value.identity, (previous) => ({ ...previous, identity: selected.value.identity, sessions: { ...previous.sessions, [binding.sessionId]: 'allow' } }))
  }
  signal.throwIfAborted()
  owner.selections.set(selected.appHandle, selected)
  if (selected.value.pid === null) {
    dispatch.launch = true
    const launched = parseDto(
      Type.Object({ appHandle: Type.String(), pid: Type.Integer({ minimum: 1 }), name: Type.String(), bundleId: Type.Optional(Type.String()) }, exact),
      await owner.runtime.request('launchApp', { appHandle: selected.appHandle }, signal),
    )
    selected.value.pid = launched.pid
  }
  owner.view = { ...context.emptyView(), selection: selected.value, appHandle: selected.appHandle }
  return { method: input.method, value: snapshotJsonValue({ ...selected.value, appHandle: selected.appHandle }) }
}

const formatSelectedNativeResult = async (
  context: NativeBindingContext,
  binding: NativeBindingOptions,
  owner: Session,
  selected: Parameters<typeof captureNativeScreenshot>[3],
  input: SelectedNativeInput,
  raw: JsonValue,
  signal: AbortSignal,
): Promise<NativeResult> => {
  if (input.method === 'getState') return formatNativeObservation(owner, selected, input, raw)
  if (input.method === 'screenshot') return captureNativeScreenshot(context, binding, owner, selected, input, raw, signal)
  return formatNativeActionResult(owner, input, raw)
}

const executeSelectedNative = async (
  context: NativeBindingContext,
  binding: NativeBindingOptions,
  owner: Session,
  signal: AbortSignal,
  input: SelectedNativeInput,
  dispatch: NativeDispatchState,
): Promise<NativeResult> => {
  const selected = owner.selections.get(input.params.appHandle)
  if (!selected || !context.allowed(selected)) throw new ToolExecutionError('APP_ACCESS_REQUIRED', '应用未授权、句柄已失效或许可已撤销，请重新选择。')
  owner.view.selection = selected.value
  owner.view.appHandle = selected.appHandle
  const permissions = parseDto(osSchema, await owner.runtime.request('permissionStatus', {}, signal))
  if (!permissions.accessibility || (input.method === 'screenshot' && !permissions.screenRecording))
    throw new ToolExecutionError('PERMISSION_DENIED', '请在 macOS 隐私与安全性中授予辅助功能权限；截图还需要屏幕录制权限。授权后请重新观察，不会重放输入。')
  const params = prepareNativeParams(owner, selected, input)
  dispatch.input = !['getState', 'listWindows', 'screenshot'].includes(input.method)
  const raw = await owner.runtime.request(input.method, params, signal)
  return formatSelectedNativeResult(context, binding, owner, selected, input, raw, signal)
}

const executeNativeRequest = async (
  context: NativeBindingContext,
  binding: NativeBindingOptions,
  state: NativeBindingState,
  owner: Session,
  signal: AbortSignal,
  input: NativeToolInput,
  dispatch: NativeDispatchState,
): Promise<NativeResult> => {
  if (input.method === 'getCapabilities') return readNativeCapabilities(owner, signal)
  if (input.method === 'listApps' || input.method === 'findApps') return listNativeApps(context, input)
  if (input.method === 'getApp') return executeGetApp(context, binding, state, owner, signal, input, dispatch)
  return executeSelectedNative(context, binding, owner, signal, input, dispatch)
}

const failNativeOperation = (context: NativeBindingContext, owner: Session, input: NativeToolInput, signal: AbortSignal, dispatch: NativeDispatchState, error: unknown): never => {
  owner.view.error = (error instanceof Error ? error.message : '原生操作失败。').slice(0, 2000)
  if (dispatch.input || signal.aborted || input.method === 'getState' || input.method === 'screenshot') {
    owner.observations.clear()
    owner.screenshots.clear()
    owner.view.observation = null
  }
  context.options.changed()
  if (dispatch.launch || (dispatch.input && (signal.aborted || (error instanceof ToolExecutionError && /CANCEL|TIMEOUT|CLOSED|PROTOCOL|CLEANUP/.test(error.code)))))
    throw new ToolExecutionError('NATIVE_EFFECT_UNKNOWN', '原生操作可能已产生部分效果，已停止且不会自动重试。请先核对运行中的应用并重新观察。')
  throw error
}

const runNativeOperation = async (context: NativeBindingContext, binding: NativeBindingOptions, state: NativeBindingState, input: NativeToolInput): Promise<NativeResult> => {
  const owner = await context.session(binding.sessionId)
  const signal = AbortSignal.any([binding.signal, owner.abort.signal])
  const dispatch: NativeDispatchState = { input: false, launch: false }
  try {
    signal.throwIfAborted()
    await binding.guard()
    const result = await executeNativeRequest(context, binding, state, owner, signal, input, dispatch)
    await binding.guard()
    signal.throwIfAborted()
    owner.view.lastResult = result
    owner.view.error = null
    context.options.changed()
    return result
  } catch (error: unknown) {
    return failNativeOperation(context, owner, input, signal, dispatch, error)
  }
}

/** Execute one native tool input serialized through the binding queue. */
export const executeNativeBinding = (context: NativeBindingContext, binding: NativeBindingOptions, state: NativeBindingState, input: NativeToolInput): Promise<NativeResult> =>
  context.queue.run((): Promise<NativeResult> => runNativeOperation(context, binding, state, input))
