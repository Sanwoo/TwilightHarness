/** Cancel this wait without cancelling the underlying operation. */
export const waitWithAbort = async <T>(work: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return work
  signal.throwIfAborted()
  let abort = (): void => {}
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        abort = (): void => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
      }),
    ])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
