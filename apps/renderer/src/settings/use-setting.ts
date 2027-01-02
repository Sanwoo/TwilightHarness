import { useEffect, useEffectEvent, useState } from 'react'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import type { BuiltinPluginBridge, BuiltinSettingResults } from '../plugins/builtin-plugin-types.ts'

/** Read a plugin setting without coupling the editor's save or conflict policy to its lifecycle. */
export const useSetting = <Id extends keyof BuiltinSettingResults>(
  bridge: BuiltinPluginBridge,
  id: Id,
  accept: (value: BuiltinSettingResults[Id]) => void,
  failure: string,
): { error: string; loading: boolean; reload: () => void } => {
  const loaded = useEffectEvent(accept)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ attempt: number; bridge: BuiltinPluginBridge; id: Id; error: string }>()
  useEffect(() => {
    let active = true
    void bridge.readSetting(id).then(
      (value): void => {
        if (!active) return
        loaded(value)
        setResult({ attempt, bridge, id, error: '' })
      },
      (error: unknown): void => {
        if (active) setResult({ attempt, bridge, id, error: `${failure}：${ipcErrorMessage(error, '请重试。')}` })
      },
    )
    return (): void => {
      active = false
    }
  }, [bridge, id, attempt, failure])
  const loading = !result || result.attempt !== attempt || result.bridge !== bridge || result.id !== id
  return { error: loading ? '' : result.error, loading, reload: (): void => setAttempt((value) => value + 1) }
}
