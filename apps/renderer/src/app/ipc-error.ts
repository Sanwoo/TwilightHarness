const transportWrapper = /^Error invoking remote method '[^']+': (?:([A-Za-z_$][\w$]*): )?([\s\S]*)$/u

const parseIpcError = (error: Error): { name: string | undefined; message: string } => {
  const match = transportWrapper.exec(error.message)
  if (!match) return { name: undefined, message: error.message }
  return { name: match[1], message: match[2] ?? '' }
}

/** Remove Electron's transport wrapper and custom error class name; preserve business messages. */
export const ipcErrorMessage = (error: unknown, fallback: string): string => (error instanceof Error ? parseIpcError(error).message : fallback)

export type IpcErrorCode = 'storage-recovery'

/** Read only explicitly transported safe error categories; never trust unwrapped Renderer errors or message text. */
export const ipcErrorCode = (error: unknown): IpcErrorCode | null => (error instanceof Error && parseIpcError(error).name === 'StorageRecoveryError' ? 'storage-recovery' : null)
