import type { Resource, ResourceList } from '@workspace/shared'
import { resourceKey, webLinkUrl } from '@workspace/shared/resources'

/** Recognize a web URL or an opaque resource identity/exact imported filename, never an arbitrary local path. */
export const markdownTarget = (value: string): { kind: 'web' | 'resource'; value: string } | null => {
  const web = webLinkUrl(value)
  if (web) return { kind: 'web', value: web }
  if (/^file:[\w-]+:\d+$/.test(value)) return { kind: 'resource', value }
  try {
    const name = decodeURIComponent(value.startsWith('./') ? value.slice(2) : value)
    if (!name || /[/\\:#?\p{Cc}]/u.test(name) || name === '.' || name === '..') return null
    return { kind: 'resource', value: name }
  } catch {
    return null
  }
}

/** Resolve only a unique authorized catalog entry; ambiguous filenames do not pick an arbitrary file. */
export const markdownResource = (value: string, catalog: ResourceList): Resource | null => {
  const matches = catalog.filter((item): boolean => resourceKey(item.resource) === value || (item.resource.kind === 'file' && item.title === value))
  return matches.length === 1 ? matches[0]!.resource : null
}
