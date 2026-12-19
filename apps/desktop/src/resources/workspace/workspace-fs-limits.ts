/**
 * Module: resources/workspace/workspace-fs-limits
 * Responsibility: shared bounded workspace file read and write limits.
 * Boundary: pure constants; no storage or process access.
 */
/** Byte, line and character limits applied to workspace file reads and writes. */
export const workspaceLimits = { fileBytes: 10000000, readLines: 2000, lineChars: 2000, readBytes: 51200 } as const
