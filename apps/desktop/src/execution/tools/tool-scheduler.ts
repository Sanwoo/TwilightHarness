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

interface BatchCursor {
  next: number
  committed: number
  exclusive: boolean
  failure: unknown
}

const assertToolBatchLimit = (limit: number): void => {
  if (!Number.isInteger(limit) || limit < 1 || limit > 32) throw new RangeError('Tool concurrency must be between 1 and 32')
}

const commitReadySlots = async <C, P, R>(calls: readonly C[], pipeline: ToolBatchPipeline<C, P, R>, slots: Map<number, R>, cursor: BatchCursor): Promise<void> => {
  while (slots.has(cursor.committed)) {
    await pipeline.complete(calls[cursor.committed]!, slots.get(cursor.committed)!)
    slots.delete(cursor.committed++)
  }
}

const launchBatchCalls = async <C, P, R>(
  calls: readonly C[],
  pipeline: ToolBatchPipeline<C, P, R>,
  slots: Map<number, R>,
  running: Map<number, Promise<number>>,
  cursor: BatchCursor,
): Promise<void> => {
  while (cursor.next < calls.length && !pipeline.signal.aborted && !pipeline.stopped() && !cursor.exclusive && running.size < pipeline.limit) {
    const call = calls[cursor.next]!
    const parallel = pipeline.parallel(call)
    if (!parallel && running.size) break
    const index = cursor.next++
    const prepared = await pipeline.prepare(call)
    cursor.exclusive = !parallel
    const work = pipeline.dispatch(prepared).then(
      (result) => {
        slots.set(index, result)
        return index
      },
      (error: unknown) => {
        cursor.failure = error
        return index
      },
    )
    running.set(index, work)
    if (cursor.exclusive || cursor.failure) break
  }
}

const waitForRunningSlot = async (running: Map<number, Promise<number>>, cursor: BatchCursor): Promise<void> => {
  const index = await Promise.race(running.values())
  running.delete(index)
  if (!running.size) cursor.exclusive = false
}

const skipNextCall = async <C, P, R>(calls: readonly C[], pipeline: ToolBatchPipeline<C, P, R>, slots: Map<number, R>, cursor: BatchCursor): Promise<void> => {
  const call = calls[cursor.next]!
  slots.set(cursor.next++, await pipeline.skip(call))
}

/** Ordered policy/start/result boundaries around a rolling pool of overlapping bodies. */
export const executeToolBatch = async <C, P, R>(calls: readonly C[], pipeline: ToolBatchPipeline<C, P, R>): Promise<void> => {
  assertToolBatchLimit(pipeline.limit)
  const slots = new Map<number, R>()
  const running = new Map<number, Promise<number>>()
  const cursor: BatchCursor = { next: 0, committed: 0, exclusive: false, failure: undefined }
  try {
    while (cursor.next < calls.length || running.size) {
      await commitReadySlots(calls, pipeline, slots, cursor)
      if (cursor.failure) throw cursor.failure
      await launchBatchCalls(calls, pipeline, slots, running, cursor)
      if (running.size) {
        await waitForRunningSlot(running, cursor)
        continue
      }
      if (cursor.next < calls.length) await skipNextCall(calls, pipeline, slots, cursor)
    }
    await commitReadySlots(calls, pipeline, slots, cursor)
    if (cursor.failure) throw cursor.failure
  } catch (error: unknown) {
    await Promise.allSettled(running.values())
    // Preserve produced results even if admission of a later call failed.
    await commitReadySlots(calls, pipeline, slots, cursor)
    throw error
  }
}
