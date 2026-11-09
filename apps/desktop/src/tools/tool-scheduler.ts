export interface ToolBatchPipeline<C, P, R> {
  signal: AbortSignal
  limit: number
  parallel: (call: C) => boolean
  prepare: (call: C) => Promise<P>
  dispatch: (prepared: P) => Promise<R>
  complete: (call: C, result: R) => Promise<void>
  skip: (call: C) => Promise<R>
  stopped: () => boolean
}

/** Ordered policy/start/result boundaries around a rolling pool of overlapping bodies. */
export const executeToolBatch = async <C, P, R>(calls: readonly C[], pipeline: ToolBatchPipeline<C, P, R>): Promise<void> => {
  if (!Number.isInteger(pipeline.limit) || pipeline.limit < 1 || pipeline.limit > 32) throw new RangeError('Tool concurrency must be between 1 and 32')
  const slots = new Map<number, R>()
  const running = new Map<number, Promise<number>>()
  let next = 0
  let committed = 0
  let exclusive = false
  let failure: unknown
  const commitReady = async (): Promise<void> => {
    while (slots.has(committed)) {
      await pipeline.complete(calls[committed]!, slots.get(committed)!)
      slots.delete(committed++)
    }
  }
  try {
    while (next < calls.length || running.size) {
      await commitReady()
      if (failure) throw failure
      while (next < calls.length && !pipeline.signal.aborted && !pipeline.stopped() && !exclusive && running.size < pipeline.limit) {
        const call = calls[next]!
        const parallel = pipeline.parallel(call)
        if (!parallel && running.size) break
        const index = next++
        const prepared = await pipeline.prepare(call)
        exclusive = !parallel
        const work = pipeline.dispatch(prepared).then(
          (result) => {
            slots.set(index, result)
            return index
          },
          (error: unknown) => {
            failure = error
            return index
          },
        )
        running.set(index, work)
        if (exclusive || failure) break
      }
      if (running.size) {
        const index = await Promise.race(running.values())
        running.delete(index)
        if (!running.size) exclusive = false
        continue
      }
      if (next < calls.length) {
        const call = calls[next]!
        slots.set(next++, await pipeline.skip(call))
      }
    }
    await commitReady()
    if (failure) throw failure
  } catch (error: unknown) {
    await Promise.allSettled(running.values())
    // Preserve produced results even if admission of a later call failed.
    await commitReady()
    throw error
  }
}
