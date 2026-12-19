import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Read-only architecture gate for dependency direction, runtime cycles and composite-resource leakage. */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const srcRoot = join(repoRoot, 'apps/desktop/src')
const domains = new Set(['sessions', 'execution', 'capabilities', 'automation', 'resources', 'extensions', 'storage', 'platform', 'profile'])
const ts = createRequire(join(repoRoot, 'apps/desktop/package.json'))('typescript')

const walk = (directory) =>
  readdirSync(directory).flatMap((name) => {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) return walk(path)
    return /\.[cm]?[jt]sx?$/.test(name) && !name.endsWith('.d.ts') ? [path] : []
  })

const parseImports = (file) => {
  const content = readFileSync(file, 'utf8')
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const lineOf = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
  const result = []
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause
      const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : undefined
      const onlyNamedTypes = !!named && named.length > 0 && named.every((element) => element.isTypeOnly) && !clause?.name
      const typeOnly = !!clause && (clause.isTypeOnly || onlyNamedTypes)
      result.push({ specifier: node.moduleSpecifier.text, typeOnly, line: lineOf(node) })
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const elements = node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : undefined
      const onlyNamedTypes = !!elements && elements.length > 0 && elements.every((element) => element.isTypeOnly)
      result.push({ specifier: node.moduleSpecifier.text, typeOnly: node.isTypeOnly || onlyNamedTypes, line: lineOf(node) })
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) {
      result.push({ specifier: node.arguments[0].text, typeOnly: false, line: lineOf(node) })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return result
}

const files = walk(srcRoot)
const graph = new Map()
const importsByFile = new Map()
for (const file of files) {
  const imports = parseImports(file)
  importsByFile.set(file, imports)
  const targets = new Map()
  for (const entry of imports) {
    if (!entry.specifier.startsWith('.')) continue
    const target = resolve(dirname(file), entry.specifier)
    const candidates = [target, `${target}.ts`, `${target}.tsx`, join(target, 'index.ts')]
    const resolved = candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile())
    if (resolved && files.includes(resolved)) targets.set(resolved, (targets.get(resolved) ?? false) || !entry.typeOnly)
  }
  graph.set(file, [...targets.entries()].filter(([, runtime]) => runtime).map(([target]) => target))
}

const errors = []
const rel = (file) => relative(srcRoot, file)
const moduleOf = (file) => relative(srcRoot, file).split('/')[0]

for (const file of files) {
  const relativePath = rel(file)
  const top = moduleOf(file)
  const adapter = /-(?:ipc|preload)\.ts$/.test(relativePath)
  for (const entry of importsByFile.get(file)) {
    if (!entry.specifier.startsWith('.')) continue
    const target = resolve(dirname(file), entry.specifier)
    const resolved = [target, `${target}.ts`, `${target}.tsx`, join(target, 'index.ts')].find((candidate) => existsSync(candidate) && files.includes(candidate))
    if (!resolved) continue
    const targetRel = rel(resolved)
    const targetTop = moduleOf(resolved)
    const at = `${relativePath}:${entry.line}`
    if (domains.has(top) && targetTop === 'app' && !adapter) {
      errors.push(`${at} domain module must not import app/: ${entry.specifier}`)
    }
    if (top === 'platform' && targetTop === 'app') errors.push(`${at} platform adapter must not import app/: ${entry.specifier}`)
    if (top === 'profile' && targetTop === 'app') errors.push(`${at} profile module must not import app/: ${entry.specifier}`)
    if (top === 'kernel' && (targetTop === 'app' || (domains.has(targetTop) && !entry.typeOnly))) {
      errors.push(`${at} kernel may import domain types only via import type: ${relativePath} -> ${targetRel}`)
    }
    if (top === 'kernel' && relativePath.startsWith('kernel/contracts/') && domains.has(targetTop) && !entry.typeOnly) {
      errors.push(`${at} kernel contracts must stay type-only toward domains: ${targetRel}`)
    }
  }
  if (!relativePath.startsWith('app/') && top !== 'main.ts' && top !== 'preload.ts') {
    const content = readFileSync(file, 'utf8')
    if (/\bProfileResources\b/.test(content)) errors.push(`${relativePath} references application composite ProfileResources outside app/`)
  }
}

// Runtime file cycles (type-only imports are ignored because they erase at build time).
const color = new Map()
const stack = []
const cycles = new Set()
const visit = (node) => {
  color.set(node, 1)
  stack.push(node)
  for (const next of graph.get(node) ?? []) {
    if (color.get(next) === 1) {
      const start = stack.indexOf(next)
      const cycle = [...stack.slice(start), next].map(rel)
      cycles.add(cycle.join(' -> '))
    } else if (!color.get(next)) visit(next)
  }
  stack.pop()
  color.set(node, 2)
}
for (const file of files) if (!color.get(file)) visit(file)
for (const cycle of cycles) errors.push(`runtime dependency cycle: ${cycle}`)

if (process.argv.includes('--graph')) {
  const moduleEdges = new Map()
  for (const file of files) {
    const from = moduleOf(file)
    for (const target of graph.get(file) ?? []) {
      const to = moduleOf(target)
      if (from === to) continue
      if (!moduleEdges.has(from)) moduleEdges.set(from, new Set())
      moduleEdges.get(from).add(to)
    }
  }
  console.log('Module dependency graph:')
  for (const [from, targets] of [...moduleEdges.entries()].sort(([a], [b]) => a.localeCompare(b))) console.log(`  ${from} -> ${[...targets].sort().join(', ')}`)
}

if (errors.length) {
  console.error(`Architecture check failed with ${errors.length} violation(s):`)
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}
console.log(`Architecture check passed: ${files.length} source files, 0 runtime cycles, 0 layer violations.`)
