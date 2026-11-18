import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'

/** Hash and count the same byte stream without loading an entire artifact into memory. */
export const fileDigestWithSize = async (path: string, signal?: AbortSignal, algorithm = 'sha256'): Promise<{ bytes: number; digest: string }> => {
  const hash = createHash(algorithm)
  let bytes = 0
  for await (const chunk of createReadStream(path, { signal })) {
    const buffer: Buffer = chunk
    bytes += buffer.length
    hash.update(buffer)
  }
  return { bytes, digest: hash.digest('hex') }
}

export const fileDigest = async (path: string, signal?: AbortSignal, algorithm = 'sha256'): Promise<string> => (await fileDigestWithSize(path, signal, algorithm)).digest
