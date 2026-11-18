import { create } from 'zustand'
import type { ProfileSummary } from '@workspace/shared'

export const useProfileView = create<{ profile: ProfileSummary | null; error: string }>()(() => ({ profile: null, error: '' }))
let pending: Promise<void> | undefined
export const refreshProfile = (): Promise<void> => {
  if (pending) return pending
  if (!window.harness) return Promise.resolve()
  const read = window.harness
    .getProfile()
    .then((profile) => {
      if (pending !== read) return
      useProfileView.setState({ profile, error: '' })
    })
    .catch(() => {
      if (pending === read) useProfileView.setState({ error: '本机 Profile 读取失败。' })
    })
    .finally(() => {
      if (pending === read) pending = undefined
    })
  pending = read
  return read
}
export const clearProfile = (): void => {
  pending = undefined
  useProfileView.setState({ profile: null, error: '' })
}
