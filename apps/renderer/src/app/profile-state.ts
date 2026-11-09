import { create } from 'zustand'
import type { ProfileSummary } from '@workspace/contracts'

export const useProfileView = create<{ profile: ProfileSummary | null }>()(() => ({ profile: null }))
