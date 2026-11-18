import { isAbsolute, relative, sep } from 'node:path'

/** Lexical containment only; callers own canonicalization and filesystem authorization. */
export const containsPath = (root: string, candidate: string): boolean => {
  const part = relative(root, candidate)
  return part === '' || (!isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`))
}
