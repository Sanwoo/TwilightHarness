import { BrowserError } from './browser-error.ts'

/** Browser authority admits ordinary web URLs; pages cannot navigate Host files or choose a profile. */
export const browserUrl = (candidate: string): string => {
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    throw new BrowserError('Browser URL must be absolute HTTP(S)')
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new BrowserError('Browser URL must be credential-free HTTP(S)')
  return url.href
}

/** Website-generated Blob downloads still belong to a web origin, never the Host filesystem. */
export const browserDownloadUrl = (candidate: string): string => {
  const url = new URL(candidate)
  if (url.protocol === 'blob:') {
    browserUrl(url.origin)
    return url.href
  }
  return browserUrl(candidate)
}

export const browserLimits = { download: 32 * 1024 * 1024, screenshotBytes: 10 * 1024 * 1024, refMs: 30000, tabs: 20, downloads: 100 } as const
