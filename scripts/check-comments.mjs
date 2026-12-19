import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Comment hygiene gate: forbidden escape hatches, registered exemptions and module/API docs on foundation modules. */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const roots = ['apps/desktop/src', 'apps/renderer/src', 'packages/shared/src', 'packages/ui/src'].map((path) => join(repoRoot, path))
const allowlistPath = join(repoRoot, 'scripts/comment-allowlist.json')
const allowlist = existsSync(allowlistPath) ? JSON.parse(readFileSync(allowlistPath, 'utf8')) : []
const ts = createRequire(join(repoRoot, 'apps/desktop/package.json'))('typescript')

const walk = (directory) =>
  readdirSync(directory).flatMap((name) => {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) return walk(path)
    return /\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts') ? [path] : []
  })
const files = roots.flatMap(walk)
const errors = []
const usedAllowlist = new Set()

const foundationRoots = ['apps/desktop/src/kernel/', 'apps/desktop/src/profile/', 'apps/desktop/src/app/lifecycle/', 'apps/desktop/src/platform/ipc/', 'apps/desktop/src/platform/electron/', 'apps/desktop/src/platform/resources/', 'apps/renderer/src/app/clients/']

for (const file of files) {
  const relativePath = relative(repoRoot, file).replaceAll('\\', '/')
  const content = readFileSync(file, 'utf8')
  const lines = content.split('\n')
  lines.forEach((line, index) => {
    const at = `${relativePath}:${index + 1}`
    if (/@ts-ignore|@ts-expect-error/.test(line)) errors.push(`${at} forbidden TypeScript suppression: ${line.trim()}`)
    if (/\b(?:TODO|FIXME)\b/.test(line) && !/\b(?:TODO|FIXME)\([^)]+\)/.test(line) && !/TODO_SESSION_REQUIRED|INVALID_TODOS/.test(line)) errors.push(`${at} unregistered TODO/FIXME (use TODO(issue) or FIXME(issue))`)
    if (/eslint-disable/.test(line)) {
      const entry = allowlist.find((row) => row.file === relativePath && line.includes(row.match))
      if (!entry) errors.push(`${at} unregistered eslint-disable: ${line.trim()}`)
      else usedAllowlist.add(`${entry.file}::${entry.match}`)
    }
  })
  const isFoundation = foundationRoots.some((prefix) => relativePath.startsWith(prefix))
  if (isFoundation) {
    const firstBlock = content.trimStart()
    if (!firstBlock.startsWith('/**')) errors.push(`${relativePath} missing module header JSDoc`)
    const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const checkDoc = (node, label) => {
      const ranges = ts.getLeadingCommentRanges(content, node.getFullStart()) ?? []
      const hasDoc = ranges.some((range) => content.slice(range.pos, range.end).startsWith('/**'))
      if (!hasDoc) errors.push(`${relativePath}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1} exported ${label} missing JSDoc`)
    }
    for (const node of source.statements) {
      const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined
      if (!modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue
      if (ts.isExportDeclaration(node) || ts.isExportAssignment(node)) continue
      if (ts.isVariableStatement(node)) {
        for (const declaration of node.declarationList.declarations) checkDoc(node, `variable ${declaration.name.getText(source)}`)
      } else if ('name' in node && node.name) checkDoc(node, node.name.getText(source))
    }
  }
}

for (const entry of allowlist) {
  if (!usedAllowlist.has(`${entry.file}::${entry.match}`)) errors.push(`Stale comment allowlist entry: ${entry.file} (${entry.match})`)
}

if (errors.length) {
  console.error(`Comment check failed with ${errors.length} issue(s):`)
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}
console.log(`Comment check passed: ${files.length} source files, ${allowedCount()} registered exemptions.`)

function allowedCount() {
  return allowlist.length
}
