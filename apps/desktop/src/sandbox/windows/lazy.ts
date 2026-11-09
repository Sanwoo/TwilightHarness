import { createRequire } from 'node:module'

/** Load the existing Koffi dependency only in a native execution process. */
export const createLazyRequire = <T>(name: string, url: string): (() => T) => {
  const require = createRequire(url)
  let value: T | undefined
  return (): T => (value ??= require(name) as T)
}
