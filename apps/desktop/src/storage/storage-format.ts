/** One registry for on-disk format versions so profile, backup and store code cannot drift. */
export const PROFILE_FORMAT = 'conversation-v2\n'
export const RETIRED_PROFILE_FORMATS: ReadonlySet<string> = new Set(['conversation-v1\n'])
export const BACKUP_FORMAT = 5 as const
export const DURABLE_STORE_VERSION = 1
