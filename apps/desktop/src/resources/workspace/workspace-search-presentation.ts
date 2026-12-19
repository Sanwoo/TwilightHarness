import type { WorkspaceSearchResult, WorkspaceSearchValue } from '@workspace/shared/resources'

const metadataBytes = 65_536
const inlineTokens = 12_500
const retrievalHint = 'Use read with offset/limit, or grep this path to search within it.'

/** Line previews count UTF-8 bytes; a split code point belongs entirely to the omitted suffix. */
const previewLine = (text: string): { text: string; truncated: boolean } => {
  const bytes = Buffer.from(text)
  if (bytes.length <= 2000) return { text, truncated: false }
  let end = 2000
  while ((bytes[end]! & 0xc0) === 0x80) end--
  return { text: bytes.subarray(0, end).toString('utf8'), truncated: true }
}

/** The complete content hash survives projection, so changes beyond the visible page still count as progress. */
export const projectWorkspaceSearch = (value: WorkspaceSearchValue): WorkspaceSearchResult => {
  const projected: WorkspaceSearchResult = {
    ...value,
    files: value.files.slice(0, 100),
    matches: value.matches.slice(0, 250).map((match) => ({ ...match, ...previewLine(match.text) })),
    truncated: value.total > value.limit,
  }
  // Each item includes its comma; nonempty arrays omit their final comma.
  const fileBytes = projected.files.map((file) => Buffer.byteLength(JSON.stringify(file)) + 1)
  const groups = new Map<string, number>()
  let bytes = Buffer.byteLength(JSON.stringify({ ...projected, files: [], matches: [] })) + fileBytes.reduce((sum, size) => sum + size, 0) - (projected.files.length ? 1 : 0)
  projected.matches.forEach((match): void => {
    const size = Buffer.byteLength(JSON.stringify(match)) + 1
    bytes += size
    groups.set(match.path, (groups.get(match.path) ?? 0) + size)
  })
  if (projected.matches.length) bytes--
  if (bytes <= metadataBytes) return projected
  if (value.limit === 100) {
    while (projected.files.length > 1 && bytes > metadataBytes) {
      bytes -= fileBytes.pop()!
      projected.files.pop()
    }
  } else {
    // DSH drops whole trailing file groups and retains at least one real group, even when it alone exceeds the metadata budget.
    let end = projected.matches.length
    while (groups.size > 1 && bytes > metadataBytes) {
      const path = projected.matches[--end]!.path
      const size = groups.get(path)
      if (size === undefined) continue
      bytes -= size
      groups.delete(path)
    }
    projected.matches = projected.matches.filter((match) => groups.has(match.path))
  }
  projected.truncated = true
  return projected
}

const formatMatches = (matches: WorkspaceSearchValue['matches']): string => {
  const files = new Map<string, string[]>()
  matches.forEach((match): void => {
    const line = previewLine(match.text)
    const text = `Line ${match.line}: ${line.text}${line.truncated ? ' (line truncated)' : ''}`
    const group = files.get(match.path)
    if (group) group.push(text)
    else files.set(match.path, [text])
  })
  return [...files].map(([path, lines]) => `${path}\n${lines.join('\n')}`).join('\n\n')
}

/** Recovery files contain every result; grep retains the same per-line preview convention as its inline page. */
export const formatCompleteWorkspaceSearch = (value: WorkspaceSearchValue): string =>
  value.limit === 100 ? value.files.map((file) => file.path).join('\n') : `Found ${value.total} ${value.total === 1 ? 'match' : 'matches'}\n\n${formatMatches(value.matches)}`

const formatPage = (value: WorkspaceSearchValue): string => {
  if (!value.total) return value.limit === 100 ? 'No files found' : 'No matches found'
  const truncated = value.total > value.limit
  if (value.limit === 100) {
    const body = value.files
      .slice(0, 100)
      .map((file) => file.path)
      .join('\n')
    if (!truncated) return body
    const recovery = value.fullOutput
      ? `Full sorted result stored at: ${value.fullOutput.target.path}. ${retrievalHint}`
      : 'The complete result could not be saved; narrow pattern or path to see more.'
    return `${body}\n\n(Showing 100 of ${value.total} paths. ${recovery})`
  }
  const header = truncated ? `Found 250 of ${value.total} matches` : `Found ${value.total} ${value.total === 1 ? 'match' : 'matches'}`
  const body = `${header}\n\n${formatMatches(value.matches.slice(0, 250))}`
  if (!truncated) return body
  const recovery = value.fullOutput
    ? `Full grep result stored at: ${value.fullOutput.target.path}. ${retrievalHint}`
    : 'The complete result could not be saved; narrow pattern, path, or include to see more.'
  return `${body}\n\n(${recovery})`
}

const tokens = (text: string): number => Math.ceil(text.length / 4) + 4
export const workspaceSearchNeedsOutput = (value: WorkspaceSearchValue): boolean => value.total > value.limit || tokens(formatPage(value)) > inlineTokens

/** Keep model content within the installed DSH text budget only when its complete recovery file is available. */
export const formatWorkspaceSearch = (value: WorkspaceSearchValue): string => {
  const text = formatPage(value)
  if (!value.fullOutput || tokens(text) <= inlineTokens) return text
  const notice = (omitted: number): string => `(Omitted ${omitted} bytes. Full formatted result stored at: ${value.fullOutput!.target.path}. ${retrievalHint})`
  const gap = '\n\n[...]\n\n'
  const worstNotice = notice(Buffer.byteLength(text))
  if (tokens(worstNotice) > inlineTokens) return text
  const budget = Math.max(0, inlineTokens - tokens(gap) - tokens(`\n\n${worstNotice}`))
  const headLength = Math.max(0, (Math.ceil(budget / 2) - 4) * 4)
  const tailLength = Math.max(0, (Math.floor(budget / 2) - 4) * 4)
  const slice = (length: number, tail: boolean): string => {
    let cut = tail ? text.length - length : length
    if (cut > 0 && /[\uD800-\uDBFF]/u.test(text[cut - 1]!) && /[\uDC00-\uDFFF]/u.test(text[cut]!)) cut += tail ? 1 : -1
    return tail ? text.slice(cut) : text.slice(0, cut)
  }
  const head = slice(headLength, false)
  const tail = slice(tailLength, true)
  const footer = notice(Buffer.byteLength(text) - Buffer.byteLength(head) - Buffer.byteLength(tail))
  return head || tail ? `${head}${gap}${tail}\n\n${footer}` : footer
}
