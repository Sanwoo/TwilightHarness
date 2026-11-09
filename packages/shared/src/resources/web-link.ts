/** Admit explicit HTTP(S) destinations only; never hand paths, credentials or custom schemes to the OS. */
export const webLinkUrl = (value: string): string | null => {
  if (value.length > 4096 || /[\s\\\p{Cc}]/u.test(value) || !/^https?:\/\//i.test(value)) return null
  try {
    const url = new URL(value)
    return url.hostname && !url.username && !url.password && (url.protocol === 'https:' || url.protocol === 'http:') ? url.href : null
  } catch {
    return null
  }
}
