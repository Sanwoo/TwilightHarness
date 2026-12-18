/** Remove Electron's transport wrapper and custom error class name; preserve business messages. */
export const ipcErrorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:[A-Za-z_$][\w$]*: )?/u, '') : fallback
