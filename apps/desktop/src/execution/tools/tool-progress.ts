import { canonicalJson } from '@workspace/shared/common'
import { type PiState } from '@workspace/shared/tasks'
import { createHash } from 'node:crypto'

/** Strip only generated result identities; input IDs and all actual content remain significant. */
const substance = (value: unknown, search: boolean): unknown => {
  if (Array.isArray(value)) return value.map((item) => substance(item, search))
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]): boolean => !['id', 'element_ref', 'observation', 'screenshot'].includes(key) && !(search && key === 'fullOutput'))
      .map(([key, item]) => [key, substance(item, search)]),
  )
}
/** Keep a bounded repetition cache across activations; explicit page observation can poll for changes. */
export const recordToolProgress = (previous: PiState['progress'], name: string, args: string, result: unknown): { progress: NonNullable<PiState['progress']>; stalled: boolean } => {
  const call = createHash('sha256')
    .update(canonicalJson({ name, args: JSON.parse(args) as unknown }))
    .digest('hex')
  const hash = createHash('sha256')
    .update(canonicalJson(substance(result, name === 'glob' || name === 'grep')))
    .digest('hex')
  const old = previous?.find((row): boolean => row.call === call)
  const repeats = old?.result === hash ? old.repeats + 1 : 1
  return { progress: [...(previous ?? []).filter((row): boolean => row.call !== call).slice(-59), { call, result: hash, repeats }], stalled: name !== 'observe' && repeats >= 3 }
}
