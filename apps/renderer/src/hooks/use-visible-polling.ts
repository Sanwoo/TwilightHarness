import { useEffect, useEffectEvent, useRef } from 'react'
import { usePageVisible } from './background-activity.ts'

/** One read at a time; a scope change or hidden window cannot publish a late response. */
export const useVisiblePolling = <T>(key: string, interval: number | null, read: () => Promise<T>, accept: (value: T) => void, fail: (error: unknown) => void, enabled = true): void => {
  const visible = usePageVisible()
  const pending = useRef<Promise<T> | undefined>(undefined)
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
      let request: Promise<T> | undefined
      try {
        request = load()
        pending.current = request
        const value = await request
        if (active) publish(value)
      } catch (error: unknown) {
        if (active) reject(error)
      } finally {
        if (pending.current === request) pending.current = undefined
        if (active && interval !== null)
          timer = setTimeout(() => {
            void refresh()
          }, interval)
      }
    }
    void refresh()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [key, interval, visible, enabled])
}
