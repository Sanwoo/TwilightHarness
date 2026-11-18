import { fileDigest } from '../../storage/file-digest.ts'

import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { lstat, mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

// DSH 0.2.2-alpha.2, f3803c96974ad4a94195fb97e5c637e9c2a3afe3/runtime/assets.json.
export const speechAssets = [
  {
    name: 'model.int8.onnx',
    bytes: 239233841,
    sha256: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51',
    path: 'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.int8.onnx',
  },
  {
    name: 'tokens.txt',
    bytes: 315894,
    sha256: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc',
    path: 'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt',
  },
  {
    name: 'silero_vad.onnx',
    bytes: 1807522,
    sha256: 'a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28',
    path: 'csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc/silero_vad.onnx',
  },
] as const
type Asset = (typeof speechAssets)[number]

export const matchesSpeechAsset = async (directory: string, asset: Asset, signal: AbortSignal): Promise<boolean> => {
  signal.throwIfAborted()
  const path = join(directory, asset.name)
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (!info) return false
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`${asset.name} 必须是普通文件。`)
  if (info.size !== asset.bytes) return false
  return (await fileDigest(path, signal)) === asset.sha256
}

/** Publish each complete verified asset independently, so cancellation preserves reusable files. */
export const downloadSpeechAsset = async (directory: string, asset: Asset, origin: string, signal: AbortSignal, progress: (bytes: number) => void): Promise<void> => {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  if ((await lstat(directory)).isSymbolicLink()) throw new Error('模型缓存目录不能是符号链接。')
  const partial = join(directory, `.${asset.name}.${randomUUID()}.part`)
  let stage = '连接来源'
  try {
    const response = await fetch(`${origin}/${asset.path}`, { signal })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new Error(`HTTP ${response.status}`)
    }
    stage = '下载'
    let bytes = 0
    let last = 0
    const hash = createHash('sha256')
    const hashing = new Transform({
      transform(chunk: Buffer, _encoding, callback): void {
        bytes += chunk.length
        if (bytes > asset.bytes) return callback(new Error('资源大小超过固定清单。'))
        hash.update(chunk)
        if (Date.now() - last >= 100) {
          last = Date.now()
          progress(bytes)
        }
        callback(null, chunk)
      },
    })
    await pipeline(response.body, hashing, createWriteStream(partial, { flags: 'wx', mode: 0o600 }), { signal })
    stage = '校验 SHA-256'
    if (bytes !== asset.bytes || hash.digest('hex') !== asset.sha256) throw new Error('大小或 SHA-256 与固定清单不符。')
    signal.throwIfAborted()
    stage = '发布缓存'
    await rename(partial, join(directory, asset.name))
    progress(bytes)
  } catch (error: unknown) {
    if (signal.aborted) throw signal.reason
    throw new Error(`${asset.name} · ${stage} · ${origin}：${error instanceof Error ? error.message : '失败'}`, { cause: error })
  } finally {
    await rm(partial, { force: true })
  }
}
