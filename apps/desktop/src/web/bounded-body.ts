/** Read only the bounded prefix; callers retain ownership of cancellation and transport errors. */
export const readBoundedBody = async (reader: ReadableStreamDefaultReader<Uint8Array>, limit: number, overflow: 'truncate' | (() => Error)): Promise<{ bytes: Buffer; truncated: boolean }> => {
  const chunks: Uint8Array[] = []
  let length = 0
  let truncated = false
  while (true) {
    const part = await reader.read()
    if (part.done) break
    const remaining = limit - length
    if (part.value.byteLength > remaining) {
      if (overflow !== 'truncate') throw overflow()
      chunks.push(part.value.subarray(0, remaining))
      length += remaining
      truncated = true
      break
    }
    chunks.push(part.value)
    length += part.value.byteLength
  }
  return { bytes: Buffer.concat(chunks, length), truncated }
}
