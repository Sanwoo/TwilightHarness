import { outboundProxyEnvironment } from '../../platform/network/outbound-proxy.ts'
import type { TaskStream, RuntimeStatus } from '@workspace/shared'
import { initialStatus } from '@workspace/shared/shell'

import { MessageChannelMain, utilityProcess, type UtilityProcess } from 'electron'
import { appendTaskStream, streamMessageId } from '../../sessions/task-stream-projection.ts'
import type { RuntimeProbeStorage } from '../../storage/runtime-probe-checkpoints.ts'
import { canAdmitPiRun } from '../agent/pi-policy.ts'
import { isRuntimeEvent, type PiOperation, type PiResponse, type PiRun, type RuntimeCommand } from './runtime-protocol.ts'

export interface RuntimeHost {
  releasePiAgent: (sessionId: string) => void
  runPi: (run: PiRun, handle: (operation: PiOperation) => Promise<PiResponse>, signal: AbortSignal) => Promise<void>
  taskStream: (taskId: string, version: number, attempt: number, childId?: string) => TaskStream
  onTaskStream: (listener: (taskId: string) => void) => () => void
  status: () => RuntimeStatus
  probe: () => void
  stop: () => Promise<void>
  forceStop: () => Promise<void>
  process: UtilityProcess
}

/** Fork one private Runtime and acknowledge checkpoints only after main's validated commit queue. */
export const startRuntime = (entry: string, storage: RuntimeProbeStorage, changed: (status: RuntimeStatus) => void): RuntimeHost => {
  const streamListeners = new Set<(taskId: string) => void>()
  /** Publish only a task identity; each window must reauthorize the corresponding bounded read. */
  const notifyStream = (taskId: string): void => {
    for (const listener of streamListeners) listener(taskId)
  }
  const runs = new Map<
    string,
    { run: PiRun; handle: (operation: PiOperation) => Promise<PiResponse>; resolve: () => void; reject: (error: Error) => void; cleanup: () => void; lastId: number; stream: TaskStream }
  >()
  const commits = new Set<Promise<void>>()
  const control = new MessageChannelMain()
  control.port1.start()
  const heartbeat = setInterval((): void => control.port1.postMessage('alive'), 1000)
  let status = initialStatus()
  let exited = false
  let spawned = false
  let stopped = false
  let forced = false
  let closing = false
  let stopping: Promise<void> | undefined
  let rejectStop: ((error: Error) => void) | undefined
  let lastCommitId = 0
  const runtimeEnv: Record<string, string> = outboundProxyEnvironment()
  for (const key of ['PATH', 'LANG', 'TMPDIR', 'SystemRoot']) {
    const value = process.env[key]
    if (value !== undefined) runtimeEnv[key] = value
  }
  const child = utilityProcess.fork(entry, [], { serviceName: 'Twilight Harness Runtime', stdio: 'inherit', env: runtimeEnv })
  /** Replace and publish the validated status. */
  const update = (next: RuntimeStatus): void => {
    status = next
    changed(next)
  }
  /** Send only the private command union to a live utility. */
  const send = (command: RuntimeCommand): void => {
    if (!exited) child.postMessage(command)
  }
  /** Hydrate Runtime from the last main-confirmed disk snapshot. */
  child.once('spawn', (): void => {
    spawned = true
    child.postMessage({ type: 'initialize', checkpoint: storage.checkpoint() }, [control.port2])
    if (closing) send({ type: 'shutdown' })
  })
  /** Validate status and commit requests before touching storage or the public bridge. */
  child.on('message', (message: unknown): void => {
    if (!isRuntimeEvent(message)) {
      update({ ...status, phase: 'failed', error: 'Runtime 返回了无效消息。' })
      rejectStop?.(new Error('Invalid Runtime message'))
      return
    }
    if (message.type === 'pi-request') {
      const active = runs.get(message.runId)
      if (!active || active.run.runId !== message.runId || message.id <= active.lastId) return
      active.lastId = message.id
      if (message.operation.kind === 'request-error' && active.stream?.requestId === message.operation.requestId) {
        active.stream = { ...active.stream, interrupted: true }
        notifyStream(active.run.taskId)
      }
      const commit = active.handle(message.operation).then(
        (reply): void => {
          const operation = message.operation
          if (!reply.isError) {
            if (operation.kind === 'request' && active.stream?.requestId !== operation.requestId) {
              const { previous = [], ...last } = active.stream ?? { runId: message.runId, requestId: '', text: '', truncated: false, committedId: null }
              active.stream = {
                id: streamMessageId(message.runId, operation.requestId),
                runId: message.runId,
                requestId: operation.requestId,
                text: '',
                truncated: false,
                committedId: null,
                previous: [...previous, ...(last.text ? [last] : [])].slice(-30),
              }
            }
            if (operation.kind === 'message' && active.stream && active.stream.requestId === operation.requestId)
              active.stream = { ...active.stream, committedId: 'committed' in reply && reply.committed ? (active.stream.id ?? null) : null, interrupted: operation.failed ?? false }
          }
          notifyStream(active.run.taskId)
          send({ type: 'pi-reply', runId: message.runId, id: message.id, reply })
        },
        (): void => send({ type: 'pi-reply', runId: message.runId, id: message.id, reply: null }),
      )
      commits.add(commit)
      void commit.finally((): void => {
        commits.delete(commit)
      })
    } else if (message.type === 'pi-done') {
      const active = runs.get(message.runId)
      if (!active) return
      runs.delete(message.runId)
      notifyStream(active.run.taskId)
      active.cleanup()
      if (message.failed) active.reject(new Error('Pi run failed; inspect committed checkpoint'))
      else active.resolve()
    } else if (message.type === 'pi-partial') {
      const active = runs.get(message.runId)
      if (active) {
        active.stream = appendTaskStream(active.stream, message.requestId, message.text, message.sequence)
        notifyStream(active.run.taskId)
      }
    } else if (message.type === 'commit') {
      if (message.id <= lastCommitId) {
        send({ type: 'rejected', id: message.id })
        return
      }
      lastCommitId = message.id
      void storage.commitCheckpoint(message.checkpoint).then(
        (): void => {
          send({ type: 'committed', id: message.id, checkpoint: message.checkpoint })
        },
        (error: unknown): void => {
          console.error('Checkpoint save failed:', error)
          send({ type: 'rejected', id: message.id })
        },
      )
    } else if (message.type === 'status') {
      if (message.status.completedProbes > storage.checkpoint().completedProbes) {
        update({ ...status, phase: 'failed', error: 'Runtime 报告了未确认的检查点。' })
        rejectStop?.(new Error('Unconfirmed Runtime status'))
        return
      }
      update(message.status)
      if (status.phase === 'failed') rejectStop?.(new Error(status.error ?? 'Runtime failed'))
    } else {
      stopped = true
    }
  })
  /** An unexpected exit preserves disk state and requires an explicit recovery decision. */
  child.once('exit', (code: number): void => {
    exited = true
    clearInterval(heartbeat)
    control.port1.close()
    for (const active of runs.values()) {
      notifyStream(active.run.taskId)
      active.cleanup()
      active.reject(new Error('Pi Runtime exited'))
    }
    runs.clear()
    if (!stopped) update({ ...status, phase: 'failed', probeRunning: false, error: `Runtime 已退出 (${code})；保留最近确认快照。` })
  })
  return {
    process: child,
    releasePiAgent: (sessionId): void => send({ type: 'pi-release', sessionId }),
    /** Send a single finite run to the private utility; cancellation never discards main's accepted writes. */
    runPi: (run, handle, signal): Promise<void> =>
      new Promise<void>((resolve, reject): void => {
        if (
          !canAdmitPiRun(
            [...runs.values()].map((active): PiRun => active.run),
            run,
          ) ||
          closing ||
          exited ||
          signal.aborted
        ) {
          reject(new Error('Pi Runtime unavailable'))
          return
        }
        const cancel = (): void => send({ type: 'pi-cancel', runId: run.runId })
        runs.set(run.runId, {
          run,
          handle,
          resolve,
          reject,
          lastId: 0,
          stream: null,
          cleanup: (): void => {
            signal.removeEventListener('abort', cancel)
          },
        })
        signal.addEventListener('abort', cancel, { once: true })
        if (spawned) send({ type: 'pi-run', run })
        else child.once('spawn', (): void => send({ type: 'pi-run', run }))
      }),
    /** Return only the exact actor attempt; callers must authorize its complete parent address. */
    taskStream: (taskId, version, attempt, childId): TaskStream => {
      const active = [...runs.values()].find(({ run }): boolean => run.childId === childId && run.taskId === taskId && run.version === version && run.attempt === attempt)
      return active?.stream ?? null
    },
    /** Subscribe to transient changes without distributing text or credentials. */
    onTaskStream: (listener): (() => void) => {
      streamListeners.add(listener)
      return (): void => {
        streamListeners.delete(listener)
      }
    },
    /** Return the last validated status. */
    status: (): RuntimeStatus => status,
    /** Admit a fixed probe only before shutdown and while Runtime is ready. */
    probe: (): void => {
      if (closing || status.phase !== 'ready') throw new Error('Runtime is not ready')
      if (status.probeRunning) return
      update({ ...status, probeRunning: true })
      send({ type: 'probe' })
    },
    /** Await Runtime's final acknowledgement and exit, then drain accepted main writes. */
    stop: (): Promise<void> => {
      if (stopping) return stopping
      if (exited)
        return Promise.all(commits).then(async (): Promise<void> => {
          if (forced) return
          if (!stopped) throw new Error('Runtime exited without a final checkpoint')
          await storage.drain()
        })
      closing = true
      const completion = new Promise<void>((resolve, reject): void => {
        /** Remove the bounded waiter regardless of success or failure. */
        const finish = (error?: Error): void => {
          clearTimeout(timeout)
          child.removeListener('exit', onExit)
          rejectStop = undefined
          if (error) reject(error)
          else resolve()
        }
        /** Verify that process exit followed the saved final checkpoint. */
        const onExit = (): void => {
          finish(stopped ? undefined : new Error('Runtime exited before checkpoint confirmation'))
        }
        const timeout = setTimeout((): void => {
          finish(new Error('等待 Runtime 检查点超时。'))
        }, 5000)
        rejectStop = (error: Error): void => {
          finish(error)
        }
        child.once('exit', onExit)
        if (spawned) send({ type: 'shutdown' })
      })
      stopping = completion
        .then(async (): Promise<void> => {
          await Promise.all(commits)
          await storage.drain()
        })
        .finally((): void => {
          stopping = undefined
        })
      return stopping
    },
    /** Terminate only after an explicit force-exit decision; retain the last saved checkpoint. */
    forceStop: async (): Promise<void> => {
      closing = true
      forced = true
      if (exited) {
        await Promise.all(commits)
        return
      }
      await new Promise<void>((resolve): void => {
        child.once('exit', (): void => {
          resolve()
        })
        child.kill()
      })
      await Promise.all(commits)
    },
  }
}
