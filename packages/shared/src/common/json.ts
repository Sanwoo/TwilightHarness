/** Encode approved business fields deterministically; object key order is never a wire hash dependency. */
export const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .sort()
    .map((key: string): string => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(',')}}`
}
