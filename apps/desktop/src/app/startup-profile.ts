import { initializeProfile, type LocalIdentity } from '../profile/directory.ts'

export interface LaunchProfile {
  directory?: string
  error?: unknown
}

/** Initialize the selected Profile only after the single-instance lock is held. */
export const initializeLaunchProfile = (userData: string, identity: LocalIdentity, locked: boolean): LaunchProfile => {
  if (!locked) return {}
  try {
    return { directory: initializeProfile(userData, identity) }
  } catch (error: unknown) {
    return { error }
  }
}
