import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Validate documentation completeness, local links and Mermaid fence structure. */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const docsRoot = join(repoRoot, 'docs')

const required = [
  'README.md',
  'architecture/overview.md',
  'architecture/process-model.md',
  'architecture/profile-lifecycle.md',
  'architecture/authorization.md',
  'architecture/task-execution.md',
  'architecture/storage-recovery.md',
  'architecture/history-pagination.md',
  'architecture/renderer-state.md',
  'architecture/testing.md',
  'architecture/performance.md',
  'reference/license-policy.md',
  'reference/audit-policy.md',
  'reference/diagnostics.md',
  'adr/0001-process-and-trust-boundaries.md',
  'adr/0011-workspace-boundary-gate.md',
  'adr/0012-performance-budgets-and-diagnostics.md',
  'adr/0002-main-owned-trusted-confirmation.md',
  'adr/0003-profile-scope-generation-lifecycle.md',
  'adr/0004-storage-format-backup-and-recovery.md',
  'adr/0005-session-journal-and-history-pagination.md',
  'adr/0006-task-turn-execution-state-machine.md',
  'adr/0007-renderer-state-and-query-architecture.md',
  'adr/0008-platform-adapters-and-sandbox.md',
  'adr/0009-testing-strategy-and-quality-gates.md',
  'adr/0010-packaging-runtime-supply-chain.md',
  'adr/0031-schedule-standalone-runs.md',
  ...[
    '0032-local-schedule-automation-completion',
    '0033-schedule-policy-and-command-automation',
    '0034-schedule-script-and-event-actions',
    '0035-project-deletion-lifecycle',
    '0036-local-automation-http-api',
    '0037-schedule-agent-management-background-and-api-management',
    '0038-model-key-storage-without-session-toggle',
    '0039-native-control-system-permissions-only',
  ].map((name) => `adr/${name}.md`),
  'adr/0040-error-driven-storage-recovery.md',
  'adr/0041-remove-compact-layout-toggle.md',
  'adr/0042-execution-settings-model-simplification.md',
  'adr/0043-model-service-dialog-connection.md',
  'adr/0044-runtime-resources-startup-self-check.md',
  'adr/0045-web-search-plaintext-key-and-settings-simplification.md',
  'adr/0046-local-trigger-interface-untrusted-input.md',
  'adr/0047-mcp-settings-dialog-and-manual-oauth.md',
  'reference/glossary.md',
  'reference/error-catalog.md',
  'reference/permission-matrix.md',
  'reference/state-machines.md',
  'reference/storage-layout.md',
  'runbooks/development.md',
  'runbooks/build-and-package.md',
  'runbooks/release-checklist.md',
  'runbooks/troubleshooting.md',
  ...[
    'app',
    'kernel',
    'profile',
    'sessions',
    'execution',
    'capabilities',
    'automation',
    'resources',
    'extensions',
    'storage',
    'platform',
    'renderer',
  ].map((name) => `modules/${name}.md`),
]

const errors = []
for (const file of required) if (!existsSync(join(docsRoot, file))) errors.push(`Missing required document: docs/${file}`)

const markdownFiles = [
  join(repoRoot, 'README.md'),
  join(repoRoot, 'AGENTS.md'),
  ...readdirSync(docsRoot).flatMap((name) => {
    const path = join(docsRoot, name)
    if (statSync(path).isDirectory()) return readdirSync(path).filter((file) => file.endsWith('.md')).map((file) => join(path, file))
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
