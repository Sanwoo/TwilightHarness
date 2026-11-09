import { useEffect, useEffectEvent, useState } from 'react'
import type { BuiltinPluginBridge, BuiltinSettingResults } from '../plugins/builtin-plugin-types.ts'

/** Read a plugin setting without coupling the editor's save or conflict policy to its lifecycle. */
export const useSetting = <Id extends keyof BuiltinSettingResults>(
  bridge: BuiltinPluginBridge,
  id: Id,
  accept: (value: BuiltinSettingResults[Id]) => void,
  failure: string,
): { error: string; reload: () => void } => {
  const loaded = useEffectEvent(accept)
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void bridge.readSetting(id).then(
      (value): void => {
        if (!active) return
        loaded(value)
        setError('')
      },
      (): void => {
        if (active) setError(failure)
      },
    )
    return (): void => {
      active = false
    }
  }, [bridge, id, attempt, failure])
  return { error, reload: (): void => setAttempt((value) => value + 1) }
}
