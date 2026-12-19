/**
 * Module: platform/process/process-table
 * Responsibility: bounded process-table sampling and ownership propagation for worker cleanup.
 * Boundary: reads OS process metadata and updates caller-owned identity tracking; owns no process state.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)

/** One sampled OS process row with its parent, group, start stamp and zombie state. */
export interface ProcessRow {
  pid: number
  parent: number
  group: number
  stamp: string
  zombie: boolean
}

const readProcessTable = async (): Promise<ProcessRow[]> => {
  const { stdout } = await execute('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,lstart=,stat='], { timeout: 3000, maxBuffer: 4000000, env: { PATH: '/usr/bin:/bin' } })
  return stdout
    .trim()
    .split('\n')
    .flatMap((line): ProcessRow[] => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.{24})\s+(\S+)/u.exec(line)
      return match ? [{ pid: Number(match[1]), parent: Number(match[2]), group: Number(match[3]), stamp: match[4]!, zombie: match[5]!.startsWith('Z') }] : []
    })
}

/** Create a process-table reader that shares one in-flight ps sample across concurrent callers. */
export const createProcessTable = (): (() => Promise<ProcessRow[]>) => {
  let sampling: Promise<ProcessRow[]> | undefined
  return () =>
    (sampling ??= readProcessTable().finally((): void => {
      sampling = undefined
    }))
}

/** Propagate ownership through root/group/stamp identity and parent links, recording observed stamps. */
export const observeProcesses = (rows: ProcessRow[], rootPid: number | undefined, identities: Map<number, string>): ProcessRow[] => {
  const owned = new Set<number>(rootPid ? [rootPid] : [])
  rows.forEach((row) => {
    if (identities.get(row.pid) === row.stamp || row.group === rootPid) owned.add(row.pid)
  })
  let previous = -1
  while (previous !== owned.size) {
    previous = owned.size
    rows.forEach((row) => {
      if (owned.has(row.parent)) owned.add(row.pid)
    })
  }
  const found = rows.filter((row) => owned.has(row.pid) && !row.zombie)
  found.forEach((row) => identities.set(row.pid, row.stamp))
  return found
}
