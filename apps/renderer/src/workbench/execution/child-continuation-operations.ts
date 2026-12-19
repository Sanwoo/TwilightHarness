/** Operation guards, command builders and controller helpers for child continuations. */
import { type Resource, type ResourceScope, type SubagentDirectory, resourceKey } from '@workspace/shared/resources'
import type { TaskInput, TaskReceipt } from '@workspace/shared/tasks'
import type { Dispatch, SetStateAction } from 'react'
import { useLocalView } from '../../app/local-state.ts'
import { openResource, resourceSessionKey, resourceViewKey, type RetainedResourceView, useResourceState } from '../resources/resource-state.ts'
import { refreshWorkbench, useWorkbench, workbenchNavigation } from '../workbench-state.ts'
import { cancelInput, continueInput, readParentTask } from './child-continuation-commands.ts'
import { desktopClient } from '../../app/clients/sessions.ts'

/** Subagent resource addressed by a child continuation. */
export type ContinuationChild = Extract<Resource, { kind: 'subagent' }>
/** One subagent directory row for the addressed child. */
export type ContinuationChildRow = SubagentDirectory[number]
/** Identity and navigation snapshot captured when a continuation command starts. */
export interface ContinuationOperation {
  epoch: number
  navigation: number
  workbench: number
  focused: boolean
}
/** In-flight acknowledgement and command state for one continuation attempt. */
export interface ContinuationAttempt extends ContinuationOperation {
  busy: boolean
  input?: TaskInput<'sendTaskCommand'> | undefined
  receipt?: TaskReceipt | undefined
  confirmation?: Promise<void> | undefined
}
/** Mutable per-address activity retained across effect replay for one mounted resource. */
export interface ContinuationActivity {
  key: string
  active: boolean
  visible: boolean
  epoch: number
  navigation: number
  send?: ContinuationAttempt | undefined
  stop?: ContinuationOperation | undefined
  latest?: ContinuationOperation | undefined
}
/** Panel-local sending, stopping and notice state for one resource key. */
export interface ContinuationPanelState {
  key: string
  sending: boolean
  stopping: boolean
  notice: string
}
/** Runtime dependencies shared by child-continuation operations for the current render. */
export interface ContinuationRuntime {
  scope: ResourceScope
  resource: ContinuationChild
  sessionKey: string
  key: string
  tabKey: string
  visible: boolean
  activity: { current: ContinuationActivity }
  directory: { refresh: () => Promise<SubagentDirectory | undefined> }
  setPanel: Dispatch<SetStateAction<ContinuationPanelState>>
  retain: (patch: Partial<RetainedResourceView> | ((view: RetainedResourceView) => Partial<RetainedResourceView>)) => void
}

/** Create the initial retained activity record for a newly addressed child resource. */
export const createContinuationActivity = (key: string, visible: boolean): ContinuationActivity => ({ key, active: false, visible, epoch: 0, navigation: 0 })
/** Resolve view, session and tab keys for the addressed continuation resource. */
export const continuationKeys = (scope: ResourceScope, resource: ContinuationChild): { key: string; sessionKey: string; tabKey: string } => ({
  key: resourceViewKey(scope, resource),
  sessionKey: resourceSessionKey(scope),
  tabKey: resourceKey(resource),
})

const ownsOperation = (runtime: ContinuationRuntime, owned: ContinuationOperation): boolean => {
  const account = useLocalView.getState().snapshot
  return (
    runtime.activity.current.active &&
    owned.epoch === runtime.activity.current.epoch &&
    account?.scopeId === runtime.scope.scopeId &&
    account.generation === runtime.scope.generation &&
    !!useResourceState.getState().sessions[runtime.sessionKey]
  )
}

const focused = (runtime: ContinuationRuntime): boolean => {
  const layout = useResourceState.getState().sessions[runtime.sessionKey]?.layout
  return runtime.visible && layout?.mode !== 'hidden' && layout?.active === runtime.tabKey
}

const operation = (runtime: ContinuationRuntime): ContinuationOperation => ({
  epoch: runtime.activity.current.epoch,
  navigation: runtime.activity.current.navigation,
  workbench: workbenchNavigation(),
  focused: focused(runtime),
})

const mayNavigate = (runtime: ContinuationRuntime, owned: ContinuationOperation): boolean =>
  ownsOperation(runtime, owned) && owned.focused && owned.navigation === runtime.activity.current.navigation && owned.workbench === workbenchNavigation() && focused(runtime)

const notify = (runtime: ContinuationRuntime, owned: ContinuationOperation, notice: string): void => {
  if (ownsOperation(runtime, owned) && runtime.activity.current.latest === owned) runtime.setPanel((state) => ({ ...state, notice }))
}

const release = (runtime: ContinuationRuntime, owned: ContinuationAttempt): void => {
  if (!ownsOperation(runtime, owned) || runtime.activity.current.send !== owned) return
  owned.busy = false
  runtime.setPanel((state) => ({ ...state, sending: false }))
}

const refreshAfter = async (runtime: ContinuationRuntime, owned: ContinuationOperation, notice: string, continued = false): Promise<void> => {
  if (!mayNavigate(runtime, owned) || runtime.activity.current.latest !== owned) return
  try {
    await refreshWorkbench(runtime.scope)
    if (!mayNavigate(runtime, owned) || runtime.activity.current.latest !== owned) return
    const rows = useWorkbench.getState().error ? undefined : await runtime.directory.refresh()
    if (!mayNavigate(runtime, owned) || runtime.activity.current.latest !== owned) return
    if (!rows) {
      notify(runtime, owned, `${notice} 状态刷新失败，请刷新子代理状态。`)
      return
    }
    const next = rows.find((row) => row.id === runtime.resource.id)
    if (continued && next && next.attempt !== runtime.resource.attempt) openResource(runtime.scope, { ...runtime.resource, attempt: next.attempt })
  } catch {
    notify(runtime, owned, `${notice} 状态刷新失败，请刷新子代理状态。`)
  }
}

const reconcile = (runtime: ContinuationRuntime, owned: ContinuationAttempt, received: TaskReceipt): Promise<void> => {
  const input = owned.input
  if (
    !input ||
    !ownsOperation(runtime, owned) ||
    received.command.command_id !== input.command.command_id ||
    useResourceState.getState().views[runtime.key]?.pending?.command.command_id !== input.command.command_id
  )
    return Promise.resolve()
  if (owned.confirmation) return owned.confirmation
  owned.receipt = received
  owned.confirmation = (async (): Promise<void> => {
    try {
      await desktopClient.confirmTaskSubmission({ scopeId: input.scopeId, generation: input.generation, commandId: received.command.command_id, rejected: received.result.status === 'rejected' })
    } catch {
      notify(runtime, owned, '回执确认失败，输入与命令已保留，请重试。')
      release(runtime, owned)
      return
    }
    if (!ownsOperation(runtime, owned) || useResourceState.getState().views[runtime.key]?.pending?.command.command_id !== input.command.command_id) {
      release(runtime, owned)
      return
    }
    const applied = received.result.status === 'applied'
    const action = input.command.action
    runtime.retain((view) => ({ pending: null, text: applied && action.kind === 'continue_child' && view.text === action.text ? '' : view.text }))
    const notice = applied ? '续接已确认，将在此电脑执行。' : `续接被拒绝：${received.result.reason ?? '执行条件变化'}。输入已保留。`
    notify(runtime, owned, notice)
    release(runtime, owned)
    await refreshAfter(runtime, owned, notice, applied)
  })()
  return owned.confirmation
}

/** Start or reuse the owned continuation attempt for a newly observed command receipt. */
export const observeContinuation = (runtime: ContinuationRuntime, input: TaskInput<'sendTaskCommand'>, received: TaskReceipt): void => {
  const previous = runtime.activity.current.send
  const owned: ContinuationAttempt = previous?.input?.command.command_id === input.command.command_id ? previous : { ...operation(runtime), busy: true, input }
  if (!ownsOperation(runtime, owned) || owned.confirmation) return
  runtime.activity.current.send = owned
  runtime.activity.current.send.busy = true
  runtime.activity.current.latest ??= owned
  runtime.setPanel((state) => ({ ...state, sending: true }))
  void reconcile(runtime, owned, received)
}

const ensureContinuationInput = async (runtime: ContinuationRuntime, owned: ContinuationAttempt, child: ContinuationChildRow | undefined, delivery: 'queue' | 'steer', text: string): Promise<void> => {
  if (owned.input || !child) return
  const row = await readParentTask(runtime.scope, runtime.resource)
  if (!ownsOperation(runtime, owned)) return
  owned.input = continueInput(runtime.scope, runtime.resource, child, row, delivery, text)
  runtime.retain({ pending: owned.input })
}

/** Submit a fresh or retained continuation command and reconcile its acknowledgement. */
export const sendContinuation = async (
  runtime: ContinuationRuntime,
  canSend: boolean,
  pending: TaskInput<'sendTaskCommand'> | null | undefined,
  child: ContinuationChildRow | undefined,
  delivery: 'queue' | 'steer',
  text: string,
): Promise<void> => {
  const { activity } = runtime
  if (!canSend || activity.current.send?.busy) return
  const previous = activity.current.send
  const owned: ContinuationAttempt = {
    ...operation(runtime),
    busy: true,
    input: pending ?? undefined,
    receipt: pending && previous?.input?.command.command_id === pending.command.command_id ? previous.receipt : undefined,
  }
  if (!ownsOperation(runtime, owned)) return
  activity.current.send = owned
  activity.current.latest = owned
  runtime.setPanel((state) => ({ ...state, sending: true, notice: '' }))
  try {
    await ensureContinuationInput(runtime, owned, child, delivery, text)
    if (!owned.input) return
    const received = owned.receipt ?? (await desktopClient.sendTaskCommand(owned.input))
    await reconcile(runtime, owned, received)
  } catch {
    if (!owned.receipt) notify(runtime, owned, owned.input ? '提交未确认。输入与命令已保留，请重试同一命令。' : '无法读取父任务状态。输入已保留，请刷新状态后重试。')
  } finally {
    if (!owned.confirmation) release(runtime, owned)
  }
}

/** Request cancellation of the addressed child attempt and confirm the stop receipt. */
export const stopContinuation = async (runtime: ContinuationRuntime, canStop: boolean, child: ContinuationChildRow | undefined): Promise<void> => {
  if (!canStop || runtime.activity.current.stop) return
  const owned = operation(runtime)
  if (!ownsOperation(runtime, owned)) return
  runtime.activity.current.stop = owned
  runtime.activity.current.latest = owned
  runtime.setPanel((state) => ({ ...state, stopping: true, notice: '' }))
  try {
    const row = await readParentTask(runtime.scope, runtime.resource)
    if (!ownsOperation(runtime, owned) || !child) return
    const received = await desktopClient.sendTaskCommand(cancelInput(runtime.scope, runtime.resource, child, row))
    if (!ownsOperation(runtime, owned)) return
    try {
      await desktopClient.confirmTaskSubmission({
        scopeId: runtime.scope.scopeId,
        generation: runtime.scope.generation,
        commandId: received.command.command_id,
        rejected: received.result.status === 'rejected',
      })
    } catch {
      notify(runtime, owned, '停止回执确认失败，请刷新状态。')
      return
    }
    if (!ownsOperation(runtime, owned)) return
    const notice = received.result.status === 'applied' ? '已接收停止请求，正在收敛。' : `停止未执行：${received.result.reason}`
    notify(runtime, owned, notice)
    await refreshAfter(runtime, owned, notice)
  } catch {
    notify(runtime, owned, '停止请求未确认，请刷新状态。')
  } finally {
    if (ownsOperation(runtime, owned) && runtime.activity.current.stop === owned) {
      runtime.activity.current.stop = undefined
      runtime.setPanel((state) => ({ ...state, stopping: false }))
    }
  }
}

const isContinuable = (current: boolean, child: ContinuationChildRow | undefined, connected: boolean, visible: boolean): boolean => current && !!child?.capability.continuable && connected && visible

const canSendContinuation = (
  child: ContinuationChildRow | undefined,
  resource: ContinuationChild,
  connected: boolean,
  visible: boolean,
  panel: ContinuationPanelState,
  pending: boolean,
  text: string,
): boolean => {
  const current = child?.attempt === resource.attempt
  const continuable = isContinuable(current, child, connected, visible)
  return connected && visible && !panel.sending && (pending || (continuable && !!text.trim()))
}

const canStopContinuation = (child: ContinuationChildRow | undefined, resource: ContinuationChild, connected: boolean, visible: boolean, panel: ContinuationPanelState): boolean =>
  child?.attempt === resource.attempt && !!child && ['ready', 'running', 'waiting'].includes(child.phase) && connected && visible && !panel.stopping

/** Derive current/continuable and send/stop availability flags for one continuation. */
export const deriveContinuationState = (input: {
  child: ContinuationChildRow | undefined
  resource: ContinuationChild
  connected: boolean
  visible: boolean
  panel: ContinuationPanelState
  pending: boolean
  text: string
}): { current: boolean; continuable: boolean; canSend: boolean; canStop: boolean } => {
  const current = input.child?.attempt === input.resource.attempt
  const continuable = isContinuable(current, input.child, input.connected, input.visible)
  return {
    current,
    continuable,
    canSend: canSendContinuation(input.child, input.resource, input.connected, input.visible, input.panel, input.pending, input.text),
    canStop: canStopContinuation(input.child, input.resource, input.connected, input.visible, input.panel),
  }
}
