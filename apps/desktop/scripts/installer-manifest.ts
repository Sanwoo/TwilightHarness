import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Type } from 'typebox'
import { parseDto } from '@workspace/shared'

/** Hash installer bytes in bounded memory and return the size of the same byte stream. */
const digest = async (path: string): Promise<{ bytes: number; sha256: string }> => {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of createReadStream(path)) {
    const buffer: Buffer = chunk
    bytes += buffer.length
    hash.update(buffer)
  }
  return { bytes, sha256: hash.digest('hex') }
}

/** Resolve one deterministic builder output from this source version and target platform. */
const target = async (root: string): Promise<{ version: string; name: string; manifest: string }> => {
  const { version } = parseDto(
    Type.Object({ version: Type.String({ pattern: '^\\d+\\.\\d+\\.\\d+(?:-[A-Za-z0-9.-]+)?$' }) }),
    JSON.parse(await readFile(join(root, 'apps/desktop/package.json'), 'utf8')),
  )
  const targets: Partial<Record<NodeJS.Platform, readonly [string, string]>> = { darwin: ['mac', 'dmg'], win32: ['win', 'exe'], linux: ['linux', 'AppImage'] }
  const platform = targets[process.platform]
  if (!platform) throw new Error('Unsupported installer platform')
  return { version, name: `Twilight-Harness-${version}-${platform[0]}-${process.arch}-unsigned.${platform[1]}`, manifest: join(root, `release/delivery-${process.platform}-${process.arch}.json`) }
}

/** Attach the exact freshly built installer digest to the existing generated delivery manifest. */
export const recordInstaller = async (root: string): Promise<void> => {
  const { name, version, manifest } = await target(root)
  const delivery: unknown = JSON.parse(await readFile(manifest, 'utf8'))
  if (!delivery || typeof delivery !== 'object') throw new Error('Missing delivery audit')
  const installer = { name, version, ...(await digest(join(root, 'release', name))) }
  await writeFile(manifest, JSON.stringify({ ...delivery, installer }, null, 2))
}
