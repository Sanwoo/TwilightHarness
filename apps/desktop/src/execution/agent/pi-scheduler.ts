/** Public facade for one root-owned independent Pi actor scheduler lifetime. */
import type { PiSchedulerOptions } from './pi-scheduler-contract.ts'
import { runSchedulerLoop } from './pi-scheduler-loop.ts'
import { createSchedulerRuntime } from './pi-scheduler-runtime.ts'

/** One root owns independent actor drivers; sibling roots never share an execution mutex. */
export const runPiScheduler = async (options: PiSchedulerOptions): Promise<void> => {
  const runtime = createSchedulerRuntime(options)
  const unsubscribe = runtime.activations.subscribe(runtime.notify)
  options.turnSignal?.addEventListener('abort', runtime.notify, { once: true })
  try {
    await runSchedulerLoop(runtime)
  } finally {
    unsubscribe()
    options.turnSignal?.removeEventListener('abort', runtime.notify)
    for (const active of runtime.running.values()) active.abort.abort()
    await Promise.allSettled([...runtime.running.values()].map((active) => active.done))
    if (runtime.signal.aborted) await runtime.activations.dispose(runtime.task)
  }
}
