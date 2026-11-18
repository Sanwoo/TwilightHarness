/** One owner serializes its effects and can drain accepted work before closing. */
export const createSerialQueue = (): { run: <T>(operation: () => T | Promise<T>) => Promise<T>; drain: () => Promise<void> } => {
  let queue = Promise.resolve()
  return {
    run: <T>(operation: () => T | Promise<T>): Promise<T> => {
      const task = queue.then(operation)
      queue = task.then(
        () => {},
        () => {},
      )
      return task
    },
    drain: () => queue,
  }
}
