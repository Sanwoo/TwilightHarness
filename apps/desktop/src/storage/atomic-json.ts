import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { syncDirectory } from './fs-sync.ts'

/** Read a UTF-8 JSON file; a missing file is absent, while malformed content remains an error. */
export const readJsonFile = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
}

/** Remove stale atomic-write staging files left by a hard crash; only this module's partial pattern is touched. */
export const cleanupJsonPartials = (directory: string, name?: string): void => {
  if (!existsSync(directory)) return
  const prefix = name ? `${name}.json.` : ''
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !/^.+\.json\.[0-9a-f-]{36}\.partial$/u.test(entry.name) || (prefix && !entry.name.startsWith(prefix))) continue
    rmSync(join(directory, entry.name), { force: true })
  }
}

/** Replace a private JSON file atomically with already-serialized contents, flushing file and directory. */
export const writeJsonText = (path: string, text: string): void => {
  const directory = dirname(path)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const temporary = `${path}.${randomUUID()}.partial`
  try {
    const fd = openSync(temporary, 'wx', 0o600)
    try {
      writeFileSync(fd, text, 'utf8')
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temporary, path)
  } catch (error: unknown) {
    rmSync(temporary, { force: true })
    throw error
  }
  syncDirectory(directory)
}

/** Replace a private JSON file atomically, flushing both contents and the directory entry. */
export const writeJsonFile = (path: string, value: unknown): void => {
  writeJsonText(path, JSON.stringify(value))
}
