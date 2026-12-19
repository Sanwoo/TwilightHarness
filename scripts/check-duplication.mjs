import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Lightweight duplicate-block detector over normalized production source lines (imports/comments/braces ignored). */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const roots = ['apps/desktop/src', 'apps/renderer/src', 'packages/shared/src', 'packages/ui/src'].map((path) => join(repoRoot, path))
const windowSize = 12
const maxRatio = 0.03

const walk = (directory) =>
  readdirSync(directory).flatMap((name) => {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) return walk(path)
    return /\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts') ? [path] : []
  })

const normalize = (line) => line.trim().replace(/\s+/g, ' ').replaceAll("'", '"').replaceAll(';', '')
const ignored = (line) => !line || line.startsWith('//') || line.startsWith('/*') || line.startsWith('*') || /^(import|export)\b.*\bfrom\b/.test(line) || /^[{}()[\],;]+$/.test(line)

const windows = new Map()
let totalWindows = 0
for (const file of roots.flatMap(walk)) {
  const relativePath = relative(repoRoot, file).replaceAll('\\', '/')
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .map((line, index) => ({ key: normalize(line), number: index + 1 }))
    .filter((line) => !ignored(line.key))
  for (let index = 0; index + windowSize <= lines.length; index++) {
    const block = lines.slice(index, index + windowSize)
    const hash = block.map((line) => line.key).join('\n')
    const window = { file: relativePath, start: block[0].number, lines: block }
    totalWindows++
    const existing = windows.get(hash)
    if (existing) existing.push(window)
    else windows.set(hash, [window])
  }
}

const blocks = []
const seen = new Set()
for (const occurrences of windows.values()) {
  if (occurrences.length < 2) continue
  for (let index = 0; index < occurrences.length; index++) {
    for (let other = index + 1; other < occurrences.length; other++) {
      const left = occurrences[index]
      const right = occurrences[other]
      if (left.file === right.file && Math.abs(left.start - right.start) < windowSize) continue
      const key = `${left.file}:${left.start}->${right.file}:${right.start}`
      if (seen.has(key)) continue
      seen.add(key)
      blocks.push({ left, right })
    }
  }
}
const duplicatedLines = new Set()
for (const { left, right } of blocks) {
  for (const line of left.lines) duplicatedLines.add(`${left.file}:${line.number}`)
  for (const line of right.lines) duplicatedLines.add(`${right.file}:${line.number}`)
}
const ratio = totalWindows ? duplicatedLines.size / totalWindows : 0
if (blocks.length) {
  console.log(`Duplicate block candidates (${blocks.length}, ratio ${(ratio * 100).toFixed(2)}%):`)
  for (const { left, right } of blocks.slice(0, 20)) console.log(`- ${left.file}:${left.start} <-> ${right.file}:${right.start} (${windowSize} lines)`)
}
if (ratio > maxRatio) {
  console.error(`Duplication check failed: ${(ratio * 100).toFixed(2)}% exceeds ${(maxRatio * 100).toFixed(0)}% budget.`)
  process.exit(1)
}
console.log(`Duplication check passed: ${(ratio * 100).toFixed(2)}% duplicate windows (${blocks.length} candidate blocks).`)
