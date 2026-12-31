import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Validate documentation completeness, local links and Mermaid fence structure. */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const docsRoot = join(repoRoot, 'docs')

const required = [
  'README.md',
  'architecture/overview.md',
  'architecture/authorization.md',
  'architecture/lifecycle.md',
  'architecture/storage.md',
  'architecture/testing.md',
  'reference/policies-and-diagnostics.md',
  ...[
    '0001-runtime-trust-and-platform',
    '0004-storage-journal-and-recovery',
    '0005-project-session-lifecycle',
    '0006-execution-and-model-runtime',
    '0007-renderer-runtime-resources-and-notifications',
    '0009-testing-ci-and-quality-gates',
    '0010-packaging-supply-chain-and-third-party',
    '0017-capabilities-credentials-and-permissions',
    '0019-settings-and-ui-simplification',
    '0030-plugins-and-extensions',
    '0031-schedules-and-automation',
    '0036-local-trigger-interface',
  ].map((name) => `adr/${name}.md`),
  'reference/glossary.md',
  'runbooks/development.md',
  'runbooks/release.md',
  ...['desktop-runtime', 'workbench', 'automation-extensions'].map((name) => `modules/${name}.md`),
]

const errors = []
for (const file of required) if (!existsSync(join(docsRoot, file))) errors.push(`Missing required document: docs/${file}`)

const markdownFiles = [
  join(repoRoot, 'README.md'),
  join(repoRoot, 'AGENTS.md'),
  ...readdirSync(docsRoot).flatMap((name) => {
    const path = join(docsRoot, name)
    if (statSync(path).isDirectory())
      return readdirSync(path)
        .filter((file) => file.endsWith('.md'))
        .map((file) => join(path, file))
    return name.endsWith('.md') ? [path] : []
  }),
]

const headingSlug = (text) =>
  text
    .replace(/[`*_~]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')

const documentAnchors = (file) => {
  const anchors = new Set()
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const match = /^#{1,6}\s+(.+?)\s*#*$/.exec(line)
    if (match) anchors.add(headingSlug(match[1]))
  }
  return anchors
}

for (const file of markdownFiles) {
  const content = readFileSync(file, 'utf8')
  const ownAnchors = documentAnchors(file)
  const lines = content.split('\n')
  let heading = ''
  lines.forEach((line, index) => {
    const headingMatch = /^#{1,6}\s+(.+?)\s*#*$/.exec(line)
    if (headingMatch) heading = headingMatch[1]
    for (const match of line.matchAll(/§\s*([0-9]+(?:\.[0-9]+)*)/g)) {
      const numbered = lines.some((candidate) => new RegExp(`^#{1,6}\\s+${match[1].replaceAll('.', '\\.')}(?:\\s|\\.|$)`).test(candidate))
      if (!numbered) errors.push(`${relative(repoRoot, file)}:${index + 1} dead section reference §${match[1]} (near "${heading}")`)
    }
  })
  const fenceCount = [...content.matchAll(/^```/gm)].length
  if (fenceCount % 2 !== 0) errors.push(`${relative(repoRoot, file)}: unbalanced fenced code blocks`)
  let inFence = false
  content.split('\n').forEach((line, index) => {
    if (line.trimStart().startsWith('```')) {
      inFence = !inFence
      return
    }
    if (inFence) return
    for (const match of line.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      const raw = match[1].trim().replace(/^<|>$/g, '')
      if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw)) continue
      const [targetRaw, fragment] = raw.split('#')
      const target = targetRaw?.split('?')[0] ?? ''
      if (!target) {
        if (fragment && !ownAnchors.has(fragment.toLowerCase())) errors.push(`${relative(repoRoot, file)}:${index + 1} broken local anchor -> #${fragment}`)
        continue
      }
      const resolved = resolve(dirname(file), decodeURIComponent(target))
      if (!existsSync(resolved)) errors.push(`${relative(repoRoot, file)}:${index + 1} broken link -> ${raw}`)
      else if (fragment && resolved.endsWith('.md') && !documentAnchors(resolved).has(fragment.toLowerCase())) errors.push(`${relative(repoRoot, file)}:${index + 1} broken anchor -> ${raw}`)
    }
  })
  for (const block of content.matchAll(/^```mermaid\n([\s\S]*?)^```/gm)) {
    const firstLine = block[1].trim().split('\n')[0] ?? ''
    if (!/^(flowchart|graph|sequenceDiagram|stateDiagram-v2|classDiagram|erDiagram|gantt|mindmap|journey)\b/.test(firstLine)) {
      errors.push(`${relative(repoRoot, file)}: invalid mermaid diagram header: ${firstLine}`)
    }
  }
}

if (errors.length) {
  console.error(`Documentation check failed with ${errors.length} issue(s):`)
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}
console.log(`Documentation check passed: ${required.length} required documents, ${markdownFiles.length} markdown files, all local links valid.`)
