import { create } from 'zustand'
import type { ProfileSummary } from '@workspace/shared/shell'
import { desktopClient, getDesktopBridge } from './clients/app.ts'

export const useProfileView = create<{ profile: ProfileSummary | null; error: string }>()(() => ({ profile: null, error: '' }))
let pending: Promise<void> | undefined
export const refreshProfile = (): Promise<void> => {
  if (pending) return pending
  if (!getDesktopBridge()) return Promise.resolve()
  const read = desktopClient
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
