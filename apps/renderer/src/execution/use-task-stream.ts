import { useEffect, useState } from 'react'
import type { ChildAddress, LocalScopeInput, TaskStream } from '@workspace/contracts'
import { refreshWorkbench } from '../app/workbench-state.ts'

/** Subscribe to selected-task invalidations; serialized fallback reads recover missed events and reconnects. */
export const useTaskStream = (
  scope: LocalScopeInput,
  projectId: string,
  taskId: string,
  version: number,
  access: string,
  enabled: boolean,
  child?: ChildAddress,
  conversationId?: string,
): TaskStream => {
  const key = JSON.stringify([scope.scopeId, scope.generation, projectId, taskId, version, access, enabled, child, conversationId])
  const [state, setState] = useState<{ key: string; stream: TaskStream } | null>(null)
  const childId = child?.id,
    childAttempt = child?.attempt
  useEffect((): (() => void) => {
    let disposed = false
    let reading = false
    let dirty = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let previous: TaskStream = null
    const input = {
      scopeId: scope.scopeId,
      generation: scope.generation,
      projectId,
      taskId,
      taskVersion: version,
      ...(conversationId ? { conversationId } : {}),
      ...(childId !== undefined && childAttempt !== undefined ? { child: { id: childId, attempt: childAttempt } } : {}),
    }
    /** Keep one read in flight, and load committed records before removing the corresponding preview. */
    const read = async (): Promise<void> => {
      if (disposed) return
      if (reading) {
        dirty = true
        return
      }
      reading = true
      clearTimeout(timer)
      try {
        const stream = await window.harness!.getTaskStream(input)
        if (disposed) return
        if ((stream && previous?.requestId !== stream.requestId) || (previous && (!stream || previous.committedId !== stream.committedId))) await refreshWorkbench(input)
        if (disposed) return
        if (JSON.stringify(stream) !== JSON.stringify(previous)) setState({ key, stream })
        previous = stream
      } catch {
        previous = null
        if (!disposed) setState({ key, stream: null })
      } finally {
        reading = false
        if (!disposed) {
          const delay = dirty ? 0 : 1500
          dirty = false
          timer = setTimeout((): void => {
            void read()
          }, delay)
        }
      }
    }
    const unsubscribe =
      enabled && window.harness
        ? window.harness.onTaskStream(input, (): void => {
            void read()
          })
        : undefined
    if (enabled && window.harness) void read()
    return (): void => {
      disposed = true
      clearTimeout(timer)
      unsubscribe?.()
    }
  }, [key, enabled, scope.scopeId, scope.generation, projectId, taskId, version, childId, childAttempt, conversationId])
  return enabled && state?.key === key ? state.stream : null
}
