import { ipcRenderer, type IpcRendererEvent } from 'electron'
import type { WorkbenchBridge } from '@workspace/shared'
import { parseDto } from '@workspace/shared/common'
import { TaskStreamWatchInput, TaskStreamNoticeSchema, taskStreamWatchChannel, taskStreamUnwatchChannel, taskStreamChangedChannel } from '@workspace/shared/resources'

/** Bind a single scoped invalidation listener before subscribing; discard late or duplicate notices. */
export const onTaskStream: WorkbenchBridge['onTaskStream'] = (input, listener): (() => void) => {
  const selection = parseDto(TaskStreamWatchInput, { ...input, subscriptionId: globalThis.crypto.randomUUID() })
  let sequence = 0
  /** Strip the Electron event and require the exact subscription and account generation. */
  const receive = (_event: IpcRendererEvent, value: unknown): void => {
    const notice = parseDto(TaskStreamNoticeSchema, value)
    if (
      notice.subscriptionId !== selection.subscriptionId ||
      notice.scopeId !== selection.scopeId ||
      notice.generation !== selection.generation ||
      notice.projectId !== selection.projectId ||
      notice.taskId !== selection.taskId ||
      notice.taskVersion !== selection.taskVersion ||
      notice.child?.id !== selection.child?.id ||
      notice.child?.attempt !== selection.child?.attempt ||
      notice.sequence <= sequence
    )
      return
    sequence = notice.sequence
    listener(notice)
  }
  ipcRenderer.on(taskStreamChangedChannel, receive)
  void ipcRenderer.invoke(taskStreamWatchChannel, selection).catch((): void => {})
  return (): void => {
    ipcRenderer.removeListener(taskStreamChangedChannel, receive)
    void ipcRenderer.invoke(taskStreamUnwatchChannel, { subscriptionId: selection.subscriptionId }).catch((): void => {})
  }
}
