import type { Resource, ResourceScope, SubagentDirectory, TaskInput, TaskReceipt, TaskViewRow } from '@workspace/shared'
import { resourceKey } from '@workspace/shared/resources'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { useLocalView } from '../../app/local-state.ts'
import { openResource, resourceSessionKey, resourceViewKey, useResourceState, useRetainedResource } from '../resources/resource-state.ts'
import { useSubagentDirectory } from '../sessions/use-subagent-directory.ts'
import { refreshWorkbench, useWorkbench, workbenchNavigation } from '../workbench-state.ts'
import { createTaskCommand } from './task-submission.ts'

type ChildResource = Extract<Resource, { kind: 'subagent' }>
type Command = TaskInput<'sendTaskCommand'>
interface Operation {
  epoch: number
  navigation: number
  workbench: number
  focused: boolean
}
interface Continuation extends Operation {
  busy: boolean
  input?: Command
  receipt?: TaskReceipt
  confirmation?: Promise<void>
}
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

/** Own addressed commands and their acknowledgements independently of child conversation rendering. */
export const useChildContinuation = (scope: ResourceScope, resource: ChildResource, visible = true): ChildContinuation => {
  const directory = useSubagentDirectory({ ...scope, taskId: resource.taskId, taskVersion: resource.taskVersion }, visible)
  const child = directory.rows.find((row) => row.id === resource.id)
  const connected = useWorkbench((state) => state.snapshot?.connected ?? false)
  const [{ text, delivery, pending }, retain] = useRetainedResource(scope, resource, (view) => ({ text: view.text, delivery: view.delivery, pending: view.pending }))
  const key = resourceViewKey(scope, resource)
  const sessionKey = resourceSessionKey(scope)
  const tabKey = resourceKey(resource)
  const [panel, setPanel] = useState({ key, sending: false, stopping: false, notice: '' })
  if (panel.key !== key) setPanel({ key, sending: false, stopping: false, notice: '' })
  const activity = useRef<{ key: string; active: boolean; visible: boolean; epoch: number; navigation: number; send?: Continuation; stop?: Operation; latest?: Operation }>({
    key,
    active: false,
    visible,
    epoch: 0,
    navigation: 0,
  })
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
      if (before?.active !== after?.active || before?.mode !== after?.mode) activity.current.navigation++
    })
  }, [sessionKey, visible])
  const receipt = useWorkbench((state) => (pending ? state.snapshot?.control?.commands.find((row) => row.command.command_id === pending.command.command_id) : undefined))
  const current = child?.attempt === resource.attempt
  const continuable = current && !!child?.capability.continuable && connected && visible
  const canSend = connected && visible && !panel.sending && (!!pending || (continuable && !!text.trim()))
  const canStop = current && !!child && ['ready', 'running', 'waiting'].includes(child.phase) && connected && visible && !panel.stopping
  const owns = (owned: Operation): boolean => {
    const account = useLocalView.getState().snapshot
    return (
      activity.current.active &&
      owned.epoch === activity.current.epoch &&
      account?.scopeId === scope.scopeId &&
      account.generation === scope.generation &&
      !!useResourceState.getState().sessions[sessionKey]
    )
  }
  const focused = (): boolean => {
    const layout = useResourceState.getState().sessions[sessionKey]?.layout
    return visible && layout?.mode !== 'hidden' && layout?.active === tabKey
  }
  const operation = (): Operation => ({ epoch: activity.current.epoch, navigation: activity.current.navigation, workbench: workbenchNavigation(), focused: focused() })
  const mayNavigate = (owned: Operation): boolean => owns(owned) && owned.focused && owned.navigation === activity.current.navigation && owned.workbench === workbenchNavigation() && focused()
  const notify = (owned: Operation, notice: string): void => {
    if (owns(owned) && activity.current.latest === owned) setPanel((state) => ({ ...state, notice }))
  }
  const release = (owned: Continuation): void => {
    if (!owns(owned) || activity.current.send !== owned) return
    owned.busy = false
    setPanel((state) => ({ ...state, sending: false }))
  }
  /** Acknowledgement is final even if its later projection refresh fails. */
  const refreshAfter = async (owned: Operation, notice: string, continued = false): Promise<void> => {
    if (!mayNavigate(owned) || activity.current.latest !== owned) return
    try {
      await refreshWorkbench(scope)
      if (!mayNavigate(owned) || activity.current.latest !== owned) return
      const rows = useWorkbench.getState().error ? undefined : await directory.refresh()
      if (!mayNavigate(owned) || activity.current.latest !== owned) return
      if (!rows) {
        notify(owned, `${notice} 状态刷新失败，请刷新子代理状态。`)
        return
      }
      const next = rows.find((row) => row.id === resource.id)
      if (continued && next && next.attempt !== resource.attempt) openResource(scope, { ...resource, attempt: next.attempt })
    } catch {
      notify(owned, `${notice} 状态刷新失败，请刷新子代理状态。`)
    }
  }
  const reconcile = (owned: Continuation, received: TaskReceipt): Promise<void> => {
    const input = owned.input
    if (!input || !owns(owned) || received.command.command_id !== input.command.command_id || useResourceState.getState().views[key]?.pending?.command.command_id !== input.command.command_id)
      return Promise.resolve()
    if (owned.confirmation) return owned.confirmation
    owned.receipt = received
    owned.confirmation = (async (): Promise<void> => {
      try {
        await window.harness!.confirmTaskSubmission({ scopeId: input.scopeId, generation: input.generation, commandId: received.command.command_id, rejected: received.result.status === 'rejected' })
      } catch {
        notify(owned, '回执确认失败，输入与命令已保留，请重试。')
        release(owned)
        return
      }
      if (!owns(owned) || useResourceState.getState().views[key]?.pending?.command.command_id !== input.command.command_id) {
        release(owned)
        return
      }
      const applied = received.result.status === 'applied'
      const action = input.command.action
      retain((view) => ({ pending: null, text: applied && action.kind === 'continue_child' && view.text === action.text ? '' : view.text }))
      const notice = applied ? '续接已确认，将在此电脑执行。' : `续接被拒绝：${received.result.reason ?? '执行条件变化'}。输入已保留。`
      notify(owned, notice)
      release(owned)
      await refreshAfter(owned, notice, applied)
    })()
    return owned.confirmation
  }
  const observe = useEffectEvent((input: Command, received: TaskReceipt): void => {
    const previous = activity.current.send
    const owned: Continuation = previous?.input?.command.command_id === input.command.command_id ? previous : { ...operation(), busy: true, input }
    if (!owns(owned) || owned.confirmation) return
    activity.current.send = owned
    activity.current.send.busy = true
    activity.current.latest ??= owned
    setPanel((state) => ({ ...state, sending: true }))
    void reconcile(owned, received)
  })
  useEffect((): void => {
    if (pending && receipt) observe(pending, receipt)
  }, [pending, receipt])
  const readParent = async (): Promise<TaskViewRow> => {
    const view = await window.harness!.getTaskView({ scopeId: scope.scopeId, generation: scope.generation, taskId: resource.taskId })
    const row = view.tasks.find((row) => row.task.task_id === resource.taskId)
    if (!row) throw new Error('Parent control metadata unavailable')
    return row
  }
  const send = async (): Promise<void> => {
    if (!canSend || activity.current.send?.busy) return
    const previous = activity.current.send
    const owned: Continuation = {
      ...operation(),
      busy: true,
      input: pending ?? undefined,
      receipt: pending && previous?.input?.command.command_id === pending.command.command_id ? previous.receipt : undefined,
    }
    if (!owns(owned)) return
    activity.current.send = owned
    activity.current.latest = owned
    setPanel((state) => ({ ...state, sending: true, notice: '' }))
    try {
      if (!owned.input && child) {
        const row = await readParent()
        if (!owns(owned)) return
        owned.input = {
          scopeId: scope.scopeId,
          generation: scope.generation,
          command: createTaskCommand({
            task_id: resource.taskId,
            task_version: resource.taskVersion,
            expected_revision: child.capability.revision,
            expected_state: row.task.phase,
            action: {
              kind: 'continue_child',
              requestId: crypto.randomUUID(),
              delivery,
              childId: child.id,
              childAttempt: resource.attempt,
              parentAttempt: child.capability.parentAttempt,
              project_version: row.current_project_version,
              text,
            },
          }),
        }
        retain({ pending: owned.input })
      }
      if (!owned.input) return
      const received = owned.receipt ?? (await window.harness!.sendTaskCommand(owned.input))
      await reconcile(owned, received)
    } catch {
      if (!owned.receipt) notify(owned, owned.input ? '提交未确认。输入与命令已保留，请重试同一命令。' : '无法读取父任务状态。输入已保留，请刷新状态后重试。')
    } finally {
      if (!owned.confirmation) release(owned)
    }
  }
  const stop = async (): Promise<void> => {
    if (!canStop || activity.current.stop) return
    const owned = operation()
    if (!owns(owned)) return
    activity.current.stop = owned
    activity.current.latest = owned
    setPanel((state) => ({ ...state, stopping: true, notice: '' }))
    try {
      const row = await readParent()
      if (!owns(owned) || !child) return
      const received = await window.harness!.sendTaskCommand({
        scopeId: scope.scopeId,
        generation: scope.generation,
        command: createTaskCommand({
          task_id: resource.taskId,
          task_version: resource.taskVersion,
          expected_revision: child.capability.revision,
          expected_state: row.task.phase,
          action: { kind: 'cancel_child', childId: child.id, childAttempt: resource.attempt, parentAttempt: child.capability.parentAttempt },
        }),
      })
      if (!owns(owned)) return
      try {
        await window.harness!.confirmTaskSubmission({ scopeId: scope.scopeId, generation: scope.generation, commandId: received.command.command_id, rejected: received.result.status === 'rejected' })
      } catch {
        notify(owned, '停止回执确认失败，请刷新状态。')
        return
      }
      if (!owns(owned)) return
      const notice = received.result.status === 'applied' ? '已接收停止请求，正在收敛。' : `停止未执行：${received.result.reason}`
      notify(owned, notice)
      await refreshAfter(owned, notice)
    } catch {
      notify(owned, '停止请求未确认，请刷新状态。')
    } finally {
      if (owns(owned) && activity.current.stop === owned) {
        activity.current.stop = undefined
        setPanel((state) => ({ ...state, stopping: false }))
      }
    }
  }
  return {
    child,
    current,
    directoryError: directory.error,
    text,
    delivery,
    pending: !!pending,
    editable: continuable && !panel.sending && !pending,
    canSend,
    canStop,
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
