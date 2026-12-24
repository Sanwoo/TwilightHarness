/**
 * Module: sessions/session-journal-format
 * Responsibility: session file fingerprints, URI encoding, zstd frame boundaries/encoding and value size accounting.
 * Boundary: pure byte-level formatting and validation; no session state mutation.
 */
import { existsSync, lstatSync } from 'node:fs'
import { constants, zstdCompressSync } from 'node:zlib'
import { relative, sep } from 'node:path'

/** Maximum uncompressed transfer size of one JSON journal frame. */
export const frameLimit = 8 * 1024 * 1024
const frameMagic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

/** Stable identity string for one session file, rejecting symlinks and non-files. */
export const fingerprint = (path: string): string | undefined => {
  if (!existsSync(path)) return undefined
  const stat = lstatSync(path, { bigint: true })
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Invalid session file')
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}

const frameHeaderSize = (descriptor: number): number => {
  const sizeFlag = descriptor >>> 6,
    single = !!(descriptor & 0x20),
    dictionary = descriptor & 3
  return 5 + (single ? 0 : 1) + (dictionary === 3 ? 4 : dictionary) + (sizeFlag ? 1 << sizeFlag : single ? 1 : 0)
}

const frameBlocksEnd = (bytes: Buffer, start: number): number | undefined => {
  let offset = start
  while (true) {
    if (offset + 3 > bytes.length) return undefined
    const block = bytes.readUIntLE(offset, 3)
    if (((block >>> 1) & 3) === 3) throw new Error('Invalid session frame block')
    offset += 3 + (((block >>> 1) & 3) === 1 ? 1 : block >>> 3)
    if (offset > bytes.length) return undefined
    if (block & 1) break
  }
  return offset
}

/** Return the end offset of one complete zstd frame, or undefined when more bytes are needed. */
export const frameEnd = (bytes: Buffer): number | undefined => {
  if (bytes.length < 4) {
    if (!bytes.equals(frameMagic.subarray(0, bytes.length))) throw new Error('Invalid session frame magic')
    return undefined
  }
  if (bytes.readUInt32LE(0) !== 0xfd2fb528) throw new Error('Invalid session frame magic')
  if (bytes.length < 5) return undefined
  const descriptor = bytes[4]!
  if (!(descriptor & 4) || descriptor & 0x18) throw new Error('Invalid session frame header')
  const offset = frameHeaderSize(descriptor)
  if (offset > bytes.length) return undefined
  const blocksEnd = frameBlocksEnd(bytes, offset)
  if (blocksEnd === undefined) return undefined
  const end = blocksEnd + (descriptor & 4 ? 4 : 0)
  return end <= bytes.length ? end : undefined
}

/** Persisted session locations are root-relative and always use POSIX separators for stable lookup keys. */
export const sessionLocation = (root: string, directory: string): string => relative(root, directory).split(sep).join('/')

/** Encode one session directory segment without path reserved characters. */
export const segment = (id: string): string => encodeURIComponent(id).replaceAll('.', '%2E')

/** Encode one journal record as a newline-delimited plain or checksummed zstd frame. */
export const encodeJournalFrame = (compressed: boolean, value: unknown): Buffer => {
  const plain = Buffer.from(`${JSON.stringify(value)}\n`)
  if (plain.length > frameLimit) throw new Error('Session record exceeds transport limit')
  return compressed ? zstdCompressSync(plain, { params: { [constants.ZSTD_c_checksumFlag]: 1 } }) : plain
}

/** Measure one entity value using the journal's persisted [key, value] JSON accounting. */
export const entityRecordBytes = (key: string, value: unknown): number => Buffer.byteLength(JSON.stringify([key, value]))

/** Build the persisted per-entity size map for an in-memory journal value map. */
export const entitySizeMap = (values: ReadonlyMap<string, unknown>): Map<string, number> => new Map([...values].map(([key, value]) => [key, entityRecordBytes(key, value)]))

/** Compute the session snapshot byte estimate from entity sizes and count. */
export const entityValueBytes = (values: ReadonlyMap<string, unknown>, sizes: ReadonlyMap<string, number>): number =>
  2 + Math.max(0, values.size - 1) + [...sizes.values()].reduce((sum, bytes) => sum + bytes, 0)
