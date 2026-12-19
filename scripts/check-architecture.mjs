#!/usr/bin/env node
/** Read-only architecture gate for workspace boundaries, bridge access, layer direction, runtime cycles and composite-resource leakage. */
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const workspaceRoots = {
  desktop: { source: 'apps/desktop/src', packageDir: 'apps/desktop', packageName: '@workspace/desktop' },
  renderer: { source: 'apps/renderer/src', packageDir: 'apps/renderer', packageName: '@workspace/renderer' },
  shared: { source: 'packages/shared/src', packageDir: 'packages/shared', packageName: '@workspace/shared' },
  ui: { source: 'packages/ui/src', packageDir: 'packages/ui', packageName: '@workspace/ui' },
}
const sharedDomains = new Set(['sessions', 'execution', 'capabilities', 'automation', 'resources', 'extensions', 'storage', 'platform', 'profile'])

const walk = (directory) =>
  readdirSync(directory).flatMap((name) => {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) return walk(path)
    return /\.(?:ts|tsx)$/u.test(name) && !name.endsWith('.d.ts') ? [path] : []
  })

const parseImports = (ts, file, content) => {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const lineOf = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
  const result = []
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause
      const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : undefined
      const onlyNamedTypes = !!named && named.length > 0 && named.every((element) => element.isTypeOnly) && !clause?.name
      result.push({ specifier: node.moduleSpecifier.text, typeOnly: !!clause && (clause.isTypeOnly || onlyNamedTypes), line: lineOf(node) })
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

const harnessAccesses = (ts, file, content) => {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const hits = []
  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'harness') hits.push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1)
    else if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) && node.argumentExpression.text === 'harness') hits.push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return hits
}

/** Run every architecture rule against a repository root and return violations plus graph statistics. */
export const checkArchitecture = (root = repoRoot, options = {}) => {
  const ts = options.ts ?? createRequire(join(root, 'apps/desktop/package.json'))('typescript')
  const packageInfo = (key) => {
    const info = workspaceRoots[key]
    const manifest = JSON.parse(readFileSync(join(root, info.packageDir, 'package.json'), 'utf8'))
    return { ...info, dependencies: Object.keys(manifest.dependencies ?? {}), devDependencies: Object.keys(manifest.devDependencies ?? {}), exports: manifest.exports ?? {} }
  }
  const packages = Object.fromEntries(Object.keys(workspaceRoots).map((key) => [key, packageInfo(key)]))
  const byName = new Map(Object.values(packages).map((info) => [info.packageName, info]))
  const fileOwner = new Map()
  const files = []
  for (const [key, info] of Object.entries(packages)) {
    for (const file of walk(join(root, info.source))) {
      files.push(file)
      fileOwner.set(file, key)
    }
  }
  const fileSet = new Set(files)
  const candidates = (path) => {
    const stripped = path.replace(/\.(?:js|jsx|mjs)$/u, '')
    return [
      path,
      `${path}.ts`,
      `${path}.tsx`,
      join(path, 'index.ts'),
      join(path, 'index.tsx'),
      `${stripped}.ts`,
      `${stripped}.tsx`,
      join(stripped, 'index.ts'),
      join(stripped, 'index.tsx'),
    ]
  }
  const resolveFile = (path) => candidates(path).find((candidate) => fileSet.has(candidate))
  const resolveWorkspaceExport = (name, specifier) => {
    const info = byName.get(name)
    if (!info) return undefined
    const suffix = specifier.slice(name.length)
    if (!suffix) return undefined
    const exportKey = `.${suffix}`
    const matches = Object.keys(info.exports).filter((key) => (key.endsWith('/*') ? exportKey.startsWith(key.slice(0, -1)) : key === exportKey))
    const match = matches.sort((left, right) => right.length - left.length)[0]
    if (!match) return undefined
    const sourcePath = join(root, info.source, match.endsWith('/*') ? exportKey.slice(2) : match.slice(2))
    return resolveFile(sourcePath)
  }
  const resolveImport = (fromFile, specifier) => {
    if (specifier.startsWith('.')) return resolveFile(resolve(dirname(fromFile), specifier))
    if (specifier.startsWith('@/')) return resolveFile(join(root, 'apps/renderer/src', specifier.slice(2)))
    if (specifier.startsWith('@workspace/')) {
      const name = `@workspace/${specifier.slice('@workspace/'.length).split('/')[0]}`
      return resolveWorkspaceExport(name, specifier)
    }
    return undefined
  }

  const errors = []
  const importsByFile = new Map()
  const graph = new Map()
  const rel = (file) => relative(root, file).replaceAll('\\', '/')
  for (const file of files) {
    const content = readFileSync(file, 'utf8')
    const imports = parseImports(ts, file, content)
    importsByFile.set(file, imports)
    const ownerKey = fileOwner.get(file)
    const owner = packages[ownerKey]
    const sourceRoot = join(root, owner.source)
    for (const entry of imports) {
      const at = `${rel(file)}:${entry.line}`
      if (entry.specifier.startsWith('.')) {
        const target = resolve(dirname(file), entry.specifier)
        if (target !== sourceRoot && !target.startsWith(`${sourceRoot}${sep}`)) errors.push(`${at} relative import must not cross workspace boundary: ${entry.specifier}`)
        continue
      }
      if (entry.specifier.startsWith('@/')) {
        if (ownerKey !== 'renderer') errors.push(`${at} only renderer may use the @/ source alias: ${entry.specifier}`)
        continue
      }
      if (entry.specifier.startsWith('node:') || entry.specifier === 'electron' || entry.specifier.startsWith('electron/')) {
        if (ownerKey !== 'desktop') errors.push(`${at} ${ownerKey} must not import Node/Electron runtime: ${entry.specifier}`)
        continue
      }
      if (entry.specifier.startsWith('@workspace/')) {
        const name = `@workspace/${entry.specifier.slice('@workspace/'.length).split('/')[0]}`
        const target = byName.get(name)
        if (!target) {
          errors.push(`${at} unknown workspace package: ${entry.specifier}`)
          continue
        }
        if (name !== owner.packageName && !owner.dependencies.includes(name)) errors.push(`${at} undeclared workspace dependency ${name} in ${owner.packageName}`)
        if (!entry.specifier.startsWith(`${name}/`) || !resolveWorkspaceExport(name, entry.specifier))
          errors.push(`${at} workspace import must use a declared public subpath export: ${entry.specifier}`)
        continue
      }
      const dependency = entry.specifier.startsWith('@') ? entry.specifier.split('/').slice(0, 2).join('/') : entry.specifier.split('/')[0]
      const typePackage = dependency.startsWith('@') ? `@types/${dependency.slice(1).replace('/', '__')}` : `@types/${dependency}`
      const allowed = entry.typeOnly ? [...owner.dependencies, ...owner.devDependencies, ...(owner.devDependencies.includes(typePackage) ? [dependency] : [])] : owner.dependencies
      if (!allowed.includes(dependency)) errors.push(`${at} undeclared external dependency ${dependency} in ${owner.packageName}`)
    }
    if (ownerKey === 'renderer' && rel(file) !== 'apps/renderer/src/app/clients/desktop-bridge.ts') {
      for (const line of harnessAccesses(ts, file, content)) errors.push(`${rel(file)}:${line} only app/clients/desktop-bridge.ts may access window.harness`)
    }
    const runtimeTargets = new Map()
    for (const entry of imports) {
      const resolved = resolveImport(file, entry.specifier)
      if (resolved && fileSet.has(resolved)) runtimeTargets.set(resolved, (runtimeTargets.get(resolved) ?? false) || !entry.typeOnly)
    }
    graph.set(file, [...runtimeTargets.entries()].filter(([, runtime]) => runtime).map(([target]) => target))
  }

  for (const file of files) {
    const relativePath = relative(join(root, packages.desktop.source), file).replaceAll('\\', '/')
    if (fileOwner.get(file) !== 'desktop') continue
    const top = relativePath.split('/')[0]
    const adapter = /-(?:ipc|preload)\.ts$/u.test(relativePath)
    for (const entry of importsByFile.get(file)) {
      if (!entry.specifier.startsWith('.')) continue
      const resolved = resolveImport(file, entry.specifier)
      if (!resolved) continue
      const targetRel = relative(join(root, packages.desktop.source), resolved).replaceAll('\\', '/')
      const targetTop = targetRel.split('/')[0]
      const at = `${rel(file)}:${entry.line}`
      if (sharedDomains.has(top) && targetTop === 'app' && !adapter) errors.push(`${at} domain module must not import app/: ${entry.specifier}`)
      if (top === 'platform' && targetTop === 'app') errors.push(`${at} platform adapter must not import app/: ${entry.specifier}`)
      if (top === 'profile' && targetTop === 'app') errors.push(`${at} profile module must not import app/: ${entry.specifier}`)
      if (top === 'kernel' && (targetTop === 'app' || (sharedDomains.has(targetTop) && !entry.typeOnly)))
        errors.push(`${at} kernel may import domain types only via import type: ${relativePath} -> ${targetRel}`)
      if (top === 'kernel' && relativePath.startsWith('kernel/contracts/') && sharedDomains.has(targetTop) && !entry.typeOnly)
        errors.push(`${at} kernel contracts must stay type-only toward domains: ${targetRel}`)
    }
    if (!relativePath.startsWith('app/') && top !== 'main.ts' && top !== 'preload.ts' && /\bProfileResources\b/u.test(readFileSync(file, 'utf8')))
      errors.push(`${relativePath} references application composite ProfileResources outside app/`)
  }

  const color = new Map()
  const stack = []
  const cycles = new Set()
  const visit = (node) => {
    color.set(node, 1)
    stack.push(node)
    for (const next of graph.get(node) ?? []) {
      if (color.get(next) === 1) cycles.add([...stack.slice(stack.indexOf(next)), next].map(rel).join(' -> '))
      else if (!color.get(next)) visit(next)
    }
    stack.pop()
    color.set(node, 2)
  }
  for (const file of files) if (!color.get(file)) visit(file)
  for (const cycle of cycles) errors.push(`runtime dependency cycle: ${cycle}`)
  return { errors, fileCount: files.length, rootCount: Object.keys(packages).length }
}

const main = () => {
  const result = checkArchitecture(repoRoot)
  if (result.errors.length) {
    console.error(`Architecture check failed with ${result.errors.length} violation(s):`)
    for (const error of result.errors) console.error(`- ${error}`)
    process.exit(1)
  }
  console.log(`Architecture check passed: ${result.fileCount} source files across ${result.rootCount} workspaces, 0 runtime cycles, 0 boundary violations.`)
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main()
