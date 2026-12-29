import { installOutboundProxy, outboundProxyEnvironment, resolveOutboundProxy } from '../../platform/network/outbound-proxy.ts'
import { createRequire } from 'node:module'
import { scheduler } from 'node:timers/promises'
import { canAdmitPiRun } from '../agent/pi-policy.ts'
import { createPiRuntimeHost, releasePiAgent } from './pi-agent-runtime.ts'
import { isRuntimeCommand, type PiOperation, type PiResponse, type PiRun, type RuntimeEvent } from './runtime-protocol.ts'

import { cleanupSessionResources } from '@earendil-works/pi-ai/session-resources'
import { PI_AI_VERSION } from '@earendil-works/pi-ai/utils/version'
import { initialStatus, type Checkpoint, type RuntimeStatus } from '@workspace/shared/shell'

// Main owns proxy diagnostics; the utility process applies the same policy without duplicating the record.
const closeOutboundProxy = await installOutboundProxy(resolveOutboundProxy(outboundProxyEnvironment()))
const port = process.parentPort
if (!port) throw new Error('Runtime requires Electron utilityProcess')
const piRuns = new Map<string, { id: string; abort: AbortController; run: PiRun; work?: Promise<void> }>()
let piId = 0
const piPending = new Map<number, { runId: string; resolve: (reply: PiResponse) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
let status: RuntimeStatus = initialStatus()
let initialized = false
let stopping = false
let work: Promise<void> | undefined
let shutdown: Promise<void> | undefined
let nextId = 0
let candidate: Checkpoint = { completedProbes: 0 }
let pending: { id: number; checkpoint: Checkpoint; resolve: () => void; reject: (error: Error) => void } | undefined
let controlSeen = Date.now()
let controlReady = false

/** Losing main authority aborts streams, rejects pending ACKs and exits without inventing a checkpoint. */
const orphaned = (): never => {
  stopping = true
  for (const run of piRuns.values()) run.abort.abort()
  for (const waiting of piPending.values()) {
    clearTimeout(waiting.timer)
    waiting.reject(new Error('Main control channel closed'))
  }
  piPending.clear()
  pending?.reject(new Error('Main control channel closed'))
  process.exit(1)
}
setInterval((): void => {
  if (Date.now() - controlSeen > 5000) orphaned()
}, 1000).unref()

/** Send a typed private event; this port is never exposed to Renderer. */
const send = (event: RuntimeEvent): void => {
  if (Date.now() - controlSeen > 5000) orphaned()
  port.postMessage(event)
}

/** Publish only confirmed progress, never an optimistic disk write. */
const publish = (): void => {
  send({ type: 'status', status })
}

/** Surface an initialization or persistence error without starting another step. */
const fail = (error: unknown): void => {
  console.error('Runtime failure:', error)
  status = { ...status, phase: 'failed', probeRunning: false, error: 'Runtime 检查点保存或初始化失败；未确认步骤不会标记完成。' }
  publish()
}

/** Wait for main's persistence acknowledgement before advancing the local checkpoint. */
const commit = (checkpoint: Checkpoint): Promise<void> =>
  new Promise<void>((resolve, reject): void => {
    if (pending) {
      reject(new Error('A checkpoint is already pending'))
      return
    }
    pending = { id: ++nextId, checkpoint, resolve, reject }
    send({ type: 'commit', id: nextId, checkpoint })
  })

/** Finish one fixed offline step and continue only after main has saved it. */
const probe = async (): Promise<void> => {
  status = { ...status, probeRunning: true }
  publish()
  await scheduler.wait(1600)
  candidate = { completedProbes: status.completedProbes + 1 }
  await commit(candidate)
  status = { ...status, completedProbes: candidate.completedProbes, probeRunning: false }
  publish()
}

/** Freeze new work, finish the current step, and acknowledge a final saved checkpoint before exit. */
const stop = async (): Promise<void> => {
  stopping = true
  status = { ...status, phase: 'stopping', error: null }
  publish()
  for (const run of piRuns.values()) run.abort.abort()
  await Promise.all([...piRuns.values()].map((run): Promise<void> | undefined => run.work))
  await work
  cleanupSessionResources()
  await commit(candidate)
  status = { ...status, completedProbes: candidate.completedProbes, probeRunning: false }
  publish()
  send({ type: 'stopped' })
  await closeOutboundProxy()
  process.exit(0)
}

/** Handle only validated initialization, fixed commands, and matching commit replies. */
port.on('message', (event: { data: unknown; ports?: Electron.MessagePortMain[] }): void => {
  if (!isRuntimeCommand(event.data)) return
  const command = event.data
  if (command.type === 'initialize' && !initialized) {
    const control = event.ports?.[0]
    if (!control) return orphaned()
    controlReady = true
    controlSeen = Date.now()
    control.on('message', (): void => {
      controlSeen = Date.now()
    })
    control.once('close', orphaned)
    control.start()
  }
  if (command.type === 'pi-reply') {
    const waiting = piPending.get(command.id)
    if (!waiting || waiting.runId !== command.runId) return
    piPending.delete(command.id)
    clearTimeout(waiting.timer)
    if (command.reply) waiting.resolve(command.reply)
    else waiting.reject(new Error('Main refused Pi commit'))
    return
  }
  if (command.type === 'pi-cancel') {
    piRuns.get(command.runId)?.abort.abort()
    return
  }
  if (command.type === 'pi-release') {
    releasePiAgent(command.sessionId)
    return
  }
  if (command.type === 'pi-run') {
    if (
      !canAdmitPiRun(
        [...piRuns.values()].map((active): PiRun => active.run),
        command.run,
      ) ||
      stopping
    ) {
      send({ type: 'pi-done', runId: command.run.runId, failed: true })
      return
    }
    const run: { id: string; abort: AbortController; run: PiRun; work?: Promise<void> } = { id: command.run.runId, abort: new AbortController(), run: command.run }
    const jobWaits = new Set<string>()
    piRuns.set(run.id, run)
    const host = createPiRuntimeHost({
      mode: command.run.mode,
      signal: run.abort.signal,
      /** Bound every private ACK wait; timeout stops the run instead of starting an unconfirmed tool. */
      request: (operation: PiOperation): Promise<PiResponse> => {
        if (!controlReady || Date.now() - controlSeen > 5000) orphaned()
        if (operation.kind === 'intent' && operation.name === 'job_output') jobWaits.add(operation.callId)
        /** Retry only reservation ACK loss; unknown tool effects stay frozen for review. */
        const rpc = (retry: boolean, current: PiOperation = operation): Promise<PiResponse> =>
          new Promise((resolve, reject): void => {
            const id = ++piId
            const timer = setTimeout(
              (): void => {
                piPending.delete(id)
                if (current.kind === 'tool' || current.kind === 'result') void rpc(false, { kind: 'result', callId: current.callId }).then(resolve, reject)
                else if (retry && current.kind === 'request') void rpc(false).then(resolve, reject)
                else reject(new Error('Main acknowledgement timeout'))
              },
              (current.kind === 'tool' || current.kind === 'result') && jobWaits.has(current.callId) ? 660000 : 15000,
            )
            piPending.set(id, { runId: run.id, resolve, reject, timer })
            send({ type: 'pi-request', runId: run.id, id, operation: current })
          })
        return rpc(true)
      },
      partial: (text: string, requestId: string): void => send({ type: 'pi-partial', runId: run.id, requestId, sequence: ++piId, text }),
    })
    run.work = host
      .run()
      .then(
        (): void => send({ type: 'pi-done', runId: run.id, failed: false }),
        (): void => send({ type: 'pi-done', runId: run.id, failed: true }),
      )
      .finally((): void => {
        piRuns.delete(run.id)
      })
    return
  }
  if (command.type === 'committed' || command.type === 'rejected') {
    if (!pending || command.id !== pending.id) return
    const waiting = pending
    pending = undefined
    if (command.type === 'committed' && command.checkpoint.completedProbes === waiting.checkpoint.completedProbes) waiting.resolve()
    else waiting.reject(new Error('Main did not confirm the checkpoint'))
    return
  }
  if (command.type === 'initialize' && !initialized) {
    initialized = true
    try {
      if (!PI_AI_VERSION) throw new Error('Pi initialization failed')
      const pi = createRequire(import.meta.url)('@earendil-works/pi-agent-core/package.json') as { version: string }
      candidate = command.checkpoint
      status = {
        phase: 'ready',
        pid: process.pid,
        completedProbes: candidate.completedProbes,
        probeRunning: false,
        error: null,
        versions: { node: process.versions.node, electron: process.versions.electron, abi: process.versions.modules, pi: pi.version },
      }
      publish()
    } catch (error: unknown) {
      fail(error)
    }
    return
  }
  if (command.type === 'shutdown' && initialized && !shutdown) {
    shutdown = stop()
      .catch(fail)
      .finally((): void => {
        shutdown = undefined
      })
  }
  if (command.type === 'probe' && initialized && !stopping && status.phase === 'ready' && !status.probeRunning) {
    work = probe().catch(fail)
  }
})
