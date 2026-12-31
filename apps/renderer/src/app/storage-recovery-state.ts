import { create } from 'zustand'
import { ipcErrorCode } from './ipc-error.ts'

interface StorageRecoveryView {
  required: boolean
  recovering: boolean
  notice: string | null
}

const initial = (): StorageRecoveryView => ({ required: false, recovering: false, notice: null })

/** Global error toast state; only an explicit storage-recovery IPC category enables the recovery action. */
export const useStorageRecovery = create<StorageRecoveryView>()(initial)

export const reportStorageRecoveryError = (error: unknown): void => {
  if (ipcErrorCode(error) !== 'storage-recovery') return
  useStorageRecovery.setState({ required: true, notice: null })
}

export const clearStorageRecovery = (): void => {
  useStorageRecovery.setState(initial())
}
