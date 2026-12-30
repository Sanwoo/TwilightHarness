import { useEffect, useEffectEvent, useRef } from 'react'
import { usePageVisible } from './use-page-visible.ts'

/** One read at a time; a scope change or hidden window cannot publish a late response. */
export const useVisiblePolling = <T>(key: string, interval: number | null, read: () => Promise<T>, accept: (value: T) => void, fail: (error: unknown) => void, enabled = true): void => {
  const visible = usePageVisible()
  const pending = useRef<Promise<void> | undefined>(undefined)
  const load = useEffectEvent(read)
  const publish = useEffectEvent(accept)
  const reject = useEffectEvent(fail)
  useEffect(() => {
    if (!visible || !enabled) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async (): Promise<void> => {
      // A previous visibility epoch may still own a request; wait without publishing its response.
      await pending.current?.catch(() => {})
      if (!active) return
      const request = Promise.resolve().then(async (): Promise<void> => {
        if (!active) return
        try {
          const value = await load()
          if (active) publish(value)
        } catch (error: unknown) {
          if (active) reject(error)
        }
      })
      pending.current = request
      void request
        .finally(() => {
          if (pending.current === request) pending.current = undefined
          if (active && interval !== null)
            timer = setTimeout(() => {
              void refresh()
            }, interval)
        })
        .catch(() => {})
    }
    void refresh()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [key, interval, visible, enabled])
}
