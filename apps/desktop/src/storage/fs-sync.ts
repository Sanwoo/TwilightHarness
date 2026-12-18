import { closeSync, constants, fsyncSync, openSync } from 'node:fs'

/** Flush a directory entry on platforms that support directory fsync. */
export const syncDirectory = (directory: string): void => {
  if (process.platform === 'win32') return
  const fd = openSync(directory, constants.O_RDONLY)
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
