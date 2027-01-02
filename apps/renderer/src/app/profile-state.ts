import { create } from 'zustand'
import type { ProfileSummary } from '@workspace/shared/shell'
import { desktopClient, getDesktopBridge } from './clients/app.ts'
import { ipcErrorMessage } from './ipc-error.ts'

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
    .catch((error: unknown) => {
      if (pending === read) useProfileView.setState({ error: `读取本机 Profile 失败：${ipcErrorMessage(error, '请重试。')}` })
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
