import { closeSync, existsSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve, toNamespacedPath } from 'node:path'

/** Native bindings stay out of read-only history and renderer startup. */
const native = async (): Promise<typeof import('koffi').default> => (await import('koffi')).default

export const acquireSessionLease = async (directory: string): Promise<() => void> => {
  await ensureSessionDirectory(directory)
  if (lstatSync(directory).isSymbolicLink()) throw new Error('Invalid session directory')
  const path = join(realpathSync.native(directory), 'session.lock')
  const koffi = await native()
  if (process.platform === 'win32') {
    const api = koffi.load('kernel32.dll')
    const create = api.func('__stdcall', 'CreateSemaphoreW', 'intptr', ['void*', 'int', 'int', 'str16'])
    const wait = api.func('__stdcall', 'WaitForSingleObject', 'uint', ['intptr', 'uint'])
    const release = api.func('__stdcall', 'ReleaseSemaphore', 'int', ['intptr', 'int', 'void*'])
    const close = api.func('__stdcall', 'CloseHandle', 'int', ['intptr'])
    const handle = create(null, 1, 1, `Local\\twilight-session-${createHash('sha256').update(resolve(path).toLowerCase()).digest('hex')}`)
    if (!handle) throw new Error('Session kernel lock unavailable')
    if (wait(handle, 0) !== 0) {
      close(handle)
      throw new Error('Session already owned by another writer')
    }
    let closed = false
    return (): void => {
      if (closed) return
      closed = true
      release(handle, 1, null)
      close(handle)
    }
  }
  const flock = koffi.load(null).func('int flock(int fd, int operation)')
  const fd = openSync(path, 'a', 0o600)
  try {
    if (flock(fd, 2 | 4) !== 0) throw new Error('Session already owned by another writer')
    const held = fstatSync(fd, { bigint: true })
    const current = statSync(path, { bigint: true })
    if (held.ino !== current.ino || held.dev !== current.dev) throw new Error('Session lock path changed')
  } catch (error) {
    closeSync(fd)
    throw error
  }
  let closed = false
  return (): void => {
    if (closed) return
    closed = true
    closeSync(fd)
  }
}

const ensureSessionDirectory = async (path: string): Promise<void> => {
  if (existsSync(path)) {
    const stat = lstatSync(path)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid session directory')
    return
  }
  await ensureSessionDirectory(dirname(path))
  if (process.platform !== 'win32') {
    try {
      mkdirSync(path, { mode: 0o700 })
    } catch (error) {
      if (!existsSync(path) || !lstatSync(path).isDirectory()) throw error
    }
    syncSessionDirectory(dirname(path))
    return
  }
  const staging = mkdtempSync(join(dirname(path), '.session-directory-'))
  try {
    await publishSessionFile(staging, path)
  } catch (error) {
    if (!existsSync(path) || !lstatSync(path).isDirectory()) throw error
  } finally {
    if (existsSync(staging)) rmSync(staging, { recursive: true })
  }
}

/** Publish only a new, already-synced file on the same volume. */
export const publishSessionFile = async (staging: string, destination: string): Promise<void> => {
  if (process.platform === 'win32') {
    const api = (await native()).load('kernel32.dll')
    const move = api.func('__stdcall', 'MoveFileExW', 'int', ['str16', 'str16', 'uint'])
    if (!move(toNamespacedPath(staging), toNamespacedPath(destination), 8)) throw new Error('Durable session publication failed')
    return
  }
  linkSync(staging, destination)
  unlinkSync(staging)
  syncSessionDirectory(dirname(destination))
}

export const syncSessionDirectory = (path: string): void => {
  if (process.platform === 'win32') return
  const fd = openSync(path, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
