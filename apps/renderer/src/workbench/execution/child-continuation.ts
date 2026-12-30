import { type ResourceScope, type SubagentDirectory } from '@workspace/shared/resources'
import type { TaskInput, TaskReceipt } from '@workspace/shared/tasks'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { useRetainedResource, useResourceState } from '../resources/resource-state.ts'
import { useSubagentDirectory } from '../sessions/use-subagent-directory.ts'
import { useWorkbench } from '../workbench-state.ts'
import {
  type ContinuationActivity,
  type ContinuationChild,
  type ContinuationPanelState,
  type ContinuationRuntime,
  continuationKeys,
  createContinuationActivity,
  deriveContinuationState,
  observeContinuation,
  sendContinuation,
  stopContinuation,
} from './child-continuation-operations.ts'

export interface ChildContinuation {
  child: SubagentDirectory[number] | undefined
  current: boolean
  directoryError: string
  text: string
  delivery: 'queue' | 'steer'
  pending: boolean
  editable: boolean
  canSend: boolean
  canStop: boolean
  notice: string
  editText: (text: string) => void
  editDelivery: (delivery: 'queue' | 'steer') => void
  send: () => Promise<void>
  stop: () => Promise<void>
  refresh: () => void
}

const useContinuationIdentity = (scope: ResourceScope, resource: ContinuationChild, visible: boolean) => {
  const { key, sessionKey, tabKey } = continuationKeys(scope, resource)
  const [panel, setPanel] = useState<ContinuationPanelState>({ key, sending: false, stopping: false, notice: '' })
  if (panel.key !== key) setPanel({ key, sending: false, stopping: false, notice: '' })
  const activity = useRef<ContinuationActivity>(createContinuationActivity(key, visible))
  useLayoutEffect(() => {
    const state = activity.current
    // Effect replay keeps the same acknowledgement; an address change retires it.
    if (state.key !== key) {
      state.key = key
      state.epoch++
      state.send = undefined
      state.stop = undefined
      state.latest = undefined
    }
    state.active = true
    return (): void => {
      state.active = false
    }
  }, [key])
  useLayoutEffect(() => {
    if (activity.current.visible !== visible) {
      activity.current.visible = visible
      activity.current.navigation++
    }
    return useResourceState.subscribe((next, previous): void => {
      const before = previous.sessions[sessionKey]?.layout
      const after = next.sessions[sessionKey]?.layout
      const beforeActive = before?.active
      const afterActive = after?.active
      const beforeMode = before?.mode
      const afterMode = after?.mode
      if (beforeActive !== afterActive || beforeMode !== afterMode) activity.current.navigation++
    })
  }, [sessionKey, visible])
  return { key, sessionKey, tabKey, panel, setPanel, activity }
}

/** Own addressed commands and their acknowledgements independently of child conversation rendering. */
export const useChildContinuation = (scope: ResourceScope, resource: ContinuationChild, visible = true): ChildContinuation => {
  const directory = useSubagentDirectory({ ...scope, taskId: resource.taskId, taskVersion: resource.taskVersion }, visible)
  const child = directory.rows.find((row) => row.id === resource.id)
  const connected = useWorkbench((state) => state.snapshot?.connected ?? false)
  const [{ text, delivery, pending }, retain] = useRetainedResource(scope, resource, (view) => ({ text: view.text, delivery: view.delivery, pending: view.pending }))
  const { key, sessionKey, tabKey, panel, setPanel, activity } = useContinuationIdentity(scope, resource, visible)
  const receipt = useWorkbench((state) => (pending ? state.snapshot?.control?.commands.find((row) => row.command.command_id === pending.command.command_id) : undefined))
  const flags = deriveContinuationState({ child, resource, connected, visible, panel, pending: !!pending, text })
  const runtime: ContinuationRuntime = { scope, resource, sessionKey, key, tabKey, visible, activity, directory, setPanel, retain }
  const observe = useEffectEvent((input: TaskInput<'sendTaskCommand'>, received: TaskReceipt): void => {
    observeContinuation(runtime, input, received)
  })
  useEffect((): void => {
    if (pending && receipt) observe(pending, receipt)
  }, [pending, receipt])
  const send = async (): Promise<void> => sendContinuation(runtime, flags.canSend, pending, child, delivery, text)
  const stop = async (): Promise<void> => stopContinuation(runtime, flags.canStop, child)
  return {
    child,
    current: flags.current,
    directoryError: directory.error,
    text,
    delivery,
    pending: !!pending,
    editable: flags.continuable && !panel.sending && !pending,
    canSend: flags.canSend,
    canStop: flags.canStop,
    notice: panel.notice,
    editText: (text): void => retain({ text }),
    editDelivery: (delivery): void => retain({ delivery }),
    send,
    stop,
    refresh: (): void => {
      void directory.refresh()
    },
  }
}
