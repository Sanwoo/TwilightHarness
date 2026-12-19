import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Maintainability ratchet: file size and named-function length/complexity with explicit, removable exemptions. */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const roots = ['apps/desktop/src', 'apps/renderer/src', 'packages/shared/src', 'packages/ui/src'].map((path) => join(repoRoot, path))
const allowlistPath = join(repoRoot, 'scripts/maintainability-allowlist.json')
const allowlist = existsSync(allowlistPath) ? JSON.parse(readFileSync(allowlistPath, 'utf8')) : { files: [], functions: [] }
const ts = createRequire(join(repoRoot, 'apps/desktop/package.json'))('typescript')
const maxFileLines = 300
const maxFunctionLines = 60
const maxComplexity = 15

const walk = (directory) =>
  readdirSync(directory).flatMap((name) => {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) return walk(path)
    return /\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts') && !name.endsWith('.test.ts') && !name.endsWith('.test.tsx') ? [path] : []
  })
const files = roots.flatMap(walk)
const fileAllowlist = new Map(allowlist.files.map((row) => [row.file, row]))
const functionAllowlist = new Map(allowlist.functions.map((row) => [`${row.file}::${row.name}`, row]))
const usedFiles = new Set()
const usedFunctions = new Set()
const errors = []
const violations = { files: [], functions: [] }

for (const file of files) {
  const relativePath = relative(repoRoot, file).replaceAll('\\', '/')
  const content = readFileSync(file, 'utf8')
  const lines = content.split('\n')
  const lineCount = lines.at(-1) === '' ? lines.length - 1 : lines.length
  if (lineCount > maxFileLines) {
    if (fileAllowlist.has(relativePath)) usedFiles.add(relativePath)
    else violations.files.push({ file: relativePath, lines: lineCount, reason: `Exceeds 300-line target (${lineCount}); split into cohesive modules before removing this exempted entry.` })
  }
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const lineOf = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
  const visit = (node) => {
    let name
    if (ts.isFunctionDeclaration(node) && node.name) name = node.name.text
    else if (ts.isMethodDeclaration(node) && node.name && ts.isIdentifier(node.name)) name = node.name.text
    else if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) name = node.parent.name.text
    else if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && ts.isPropertyAssignment(node.parent) && ts.isIdentifier(node.parent.name)) name = node.parent.name.text
    if (name && (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node))) {
      const start = lineOf(node)
      const length = source.getLineAndCharacterOfPosition(node.getEnd()).line + 1 - start + 1
      let complexity = 1
      const countComplexity = (child) => {
        if (child !== node && (ts.isFunctionDeclaration(child) || ts.isFunctionExpression(child) || ts.isArrowFunction(child) || ts.isMethodDeclaration(child))) return
        if ([ts.SyntaxKind.IfStatement, ts.SyntaxKind.ForStatement, ts.SyntaxKind.ForInStatement, ts.SyntaxKind.ForOfStatement, ts.SyntaxKind.WhileStatement, ts.SyntaxKind.DoStatement, ts.SyntaxKind.CaseClause, ts.SyntaxKind.CatchClause, ts.SyntaxKind.ConditionalExpression].includes(child.kind)) complexity++
        else if ([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(child.kind)) complexity++
        ts.forEachChild(child, countComplexity)
      }
      ts.forEachChild(node, countComplexity)
      if (length > maxFunctionLines || complexity > maxComplexity) {
        const key = `${relativePath}::${name}`
        if (functionAllowlist.has(key)) usedFunctions.add(key)
        else violations.functions.push({ file: relativePath, name, lines: length, complexity, reason: `Exceeds function size/complexity target (${length} lines, complexity ${complexity}); extract cohesive helpers before removing this exempted entry.` })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}

for (const [kind, rows] of [['file', allowlist.files.map((entry) => entry.file)], ['function', allowlist.functions.map((entry) => `${entry.file}::${entry.name}`)]]) {
  const seen = new Set()
  for (const key of rows) {
    if (seen.has(key)) errors.push(`Duplicate ${kind} allowlist entry: ${key}`)
    seen.add(key)
  }
}
for (const entry of allowlist.files) if (!usedFiles.has(entry.file)) errors.push(`Stale file allowlist entry: ${entry.file}`)
for (const entry of allowlist.functions) if (!usedFunctions.has(`${entry.file}::${entry.name}`)) errors.push(`Stale function allowlist entry: ${entry.file}::${entry.name}`)

const allErrors = [...errors, ...violations.files.map((row) => `${row.file}: ${row.lines} lines exceeds ${maxFileLines}`), ...violations.functions.map((row) => `${row.file}::${row.name}: ${row.lines} lines / complexity ${row.complexity}`)]
if (process.argv.includes('--write-allowlist')) {
  const mergeBy = (left, right, keyOf) => {
    const merged = new Map(left.map((entry) => [keyOf(entry), entry]))
    for (const entry of right) merged.set(keyOf(entry), entry)
    return [...merged.values()]
  }
  const next = {
    files: mergeBy(allowlist.files, violations.files.map(({ file, reason }) => ({ file, reason })), (entry) => entry.file).sort((a, b) => a.file.localeCompare(b.file)),
    functions: mergeBy(allowlist.functions, violations.functions.map(({ file, name, reason }) => ({ file, name, reason })), (entry) => `${entry.file}::${entry.name}`).sort((a, b) =>
      `${a.file}:${a.name}`.localeCompare(`${b.file}:${b.name}`),
    ),
  }
  writeFileSync(allowlistPath, `${JSON.stringify(next, null, 2)}\n`)
  console.log(`Recorded ${next.files.length} file and ${next.functions.length} unique function exemptions.`)
  process.exit(0)
}

if (allErrors.length) {
  console.error(`Maintainability check failed with ${allErrors.length} issue(s):`)
  for (const error of allErrors) console.error(`- ${error}`)
  process.exit(1)
}
console.log(`Maintainability check passed: ${files.length} files; ${fileAllowlist.size} file and ${functionAllowlist.size} function exemptions tracked.`)
