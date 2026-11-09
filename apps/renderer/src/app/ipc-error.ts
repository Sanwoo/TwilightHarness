/** Remove only Electron's transport wrapper; business messages may themselves contain Error:. */
export const ipcErrorMessage = (error: unknown, fallback: string): string => (error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/u, '') : fallback)
