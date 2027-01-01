#!/usr/bin/env node
/** Renderer bundle budget gate: gzip size of JS/CSS assets derived from the Vite manifest. */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const shikiRuntimePattern = /(?:^|[\\/])shiki-runtime\.ts$/u
const shikiPackagePattern = /(?:^|[\\/])node_modules[\\/](?:\.pnpm[\\/]shiki@[^\\/]+[\\/]node_modules[\\/])?shiki[\\/]/u

const isShikiRuntimeKey = (key) => shikiRuntimePattern.test(key)
/** Only the real Shiki package inside node_modules may be recursed as Shiki graph. */
const isShikiModuleKey = (key) => isShikiRuntimeKey(key) || shikiPackagePattern.test(key)

/** Collect the app graph: static imports plus non-Shiki dynamic imports from every isEntry root. */
const appReachableFiles = (manifest, entries, runtimeKey) => {
  const files = new Set()
  const visited = new Set()
  const visit = (key) => {
    if (!manifest[key]) throw new Error(`Manifest entry is missing: ${key}`)
    if (visited.has(key)) return
    visited.add(key)
    const entry = manifest[key]
    if (entry.file) files.add(entry.file)
    for (const file of entry.css ?? []) files.add(file)
    for (const dependency of entry.imports ?? []) {
      if (isShikiRuntimeKey(dependency)) throw new Error(`Shiki runtime is statically reachable from an app entry: ${dependency}`)
      visit(dependency)
    }
    for (const dependency of entry.dynamicImports ?? []) {
      if (isShikiModuleKey(dependency)) continue
      visit(dependency)
    }
  }
  for (const entry of entries) visit(entry)
  if (entries.some(isShikiRuntimeKey)) throw new Error(`Shiki runtime is statically reachable from an app entry: ${runtimeKey}`)
  return files
}

const shikiReachableFiles = (manifest, runtimeKey) => {
  const files = new Set()
  const visited = new Set()
  const walk = (key) => {
    if (!manifest[key]) throw new Error(`Manifest entry is missing: ${key}`)
    if (visited.has(key)) return
    visited.add(key)
    const entry = manifest[key]
    if (entry.file) files.add(entry.file)
    for (const file of entry.css ?? []) files.add(file)
    for (const dependency of entry.imports ?? []) walk(dependency)
    for (const dependency of entry.dynamicImports ?? []) if (isShikiModuleKey(dependency)) walk(dependency)
  }
  walk(runtimeKey)
  return files
}

/** Measure unique manifest JS/CSS outputs and return gzip sizes in KiB. */
export const measureBundle = (distDir) => {
  const manifestPath = join(distDir, '.vite/manifest.json')
  if (!existsSync(manifestPath)) throw new Error(`Missing Vite manifest: ${manifestPath}`)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const manifestKeys = new Set(Object.keys(manifest))
  for (const [key, entry] of Object.entries(manifest)) {
    for (const dependency of [...(entry.imports ?? []), ...(entry.dynamicImports ?? [])]) {
      if (!manifestKeys.has(dependency)) throw new Error(`Manifest entry ${key} references missing entry: ${dependency}`)
    }
  }
  const names = new Set()
  for (const entry of Object.values(manifest)) {
    if (entry.file && /\.(?:js|css)$/u.test(entry.file)) names.add(entry.file)
    for (const file of entry.css ?? []) if (/\.css$/u.test(file)) names.add(file)
  }
  const entries = Object.keys(manifest).filter((key) => manifest[key].isEntry)
  const shikiRuntimeKeys = Object.keys(manifest).filter(isShikiRuntimeKey)
  if (shikiRuntimeKeys.length !== 1) throw new Error(`Expected exactly one shiki-runtime.ts manifest entry, found ${shikiRuntimeKeys.length}`)
  const shikiRuntimeKey = shikiRuntimeKeys[0]
  const runtimeEntry = manifest[shikiRuntimeKey]
  if (!runtimeEntry.isDynamicEntry) throw new Error(`Shiki runtime must remain a dynamic entry: ${shikiRuntimeKey}`)
  const appFiles = appReachableFiles(manifest, entries, shikiRuntimeKey)
  const shikiFiles = shikiReachableFiles(manifest, shikiRuntimeKey)
  const addAsset = (file, target) => {
    const path = join(distDir, file)
    if (!existsSync(path)) throw new Error(`Manifest references missing asset file: ${file}`)
    const raw = readFileSync(path)
    target.set(file, { key: file, rawBytes: raw.length, gzipBytes: gzipSync(raw, { level: 9 }).length })
  }
  const appAssets = new Map()
  const shikiAssets = new Map()
  for (const file of names) {
    if (!/\.(?:js|css)$/u.test(file)) continue
    if (shikiFiles.has(file) && !appFiles.has(file)) addAsset(file, shikiAssets)
    else addAsset(file, appAssets)
  }
  const assets = [...appAssets.entries()].map(([file, metadata]) => ({ file, ...metadata })).sort((left, right) => right.gzipBytes - left.gzipBytes)
  const shikiOnDemandGzipKb = [...shikiAssets.values()].reduce((sum, asset) => sum + asset.gzipBytes, 0) / 1024
  const totalGzipKb = assets.reduce((sum, asset) => sum + asset.gzipBytes, 0) / 1024
  const markdownVendor = assets.filter((asset) => /markdown-vendor-/u.test(asset.file))
  return {
    files: assets.length,
    totalGzipKb: Number(totalGzipKb.toFixed(1)),
    shikiOnDemand: { files: shikiAssets.size, gzipKb: Number(shikiOnDemandGzipKb.toFixed(1)) },
    largestChunk: assets[0] ? { file: assets[0].file, gzipKb: Number((assets[0].gzipBytes / 1024).toFixed(1)) } : undefined,
    markdownVendorGzipKb: Number((markdownVendor.reduce((sum, asset) => sum + asset.gzipBytes, 0) / 1024).toFixed(1)),
    topChunks: assets.slice(0, 5).map((asset) => ({ file: asset.file, gzipKb: Number((asset.gzipBytes / 1024).toFixed(1)) })),
  }
}

/** Compare a measured bundle report against configured budgets. */
export const evaluateBundle = (report, budget) => {
  const violations = []
  const check = (label, actual, limit) => {
    if (typeof limit === 'number' && actual > limit) violations.push(`${label} ${actual} KiB exceeds budget ${limit} KiB`)
  }
  check('total gzip', report.totalGzipKb, budget.limits.totalGzipKb)
  check('largest chunk gzip', report.largestChunk?.gzipKb ?? 0, budget.limits.largestChunkGzipKb)
  check('markdown vendor gzip', report.markdownVendorGzipKb, budget.limits.markdownVendorGzipKb)
  check('Shiki on-demand gzip', report.shikiOnDemand.gzipKb, budget.limits.shikiOnDemandGzipKb)
  return { violations, passed: violations.length === 0 }
}

const main = () => {
  const budget = JSON.parse(readFileSync(join(repoRoot, 'scripts/bundle-budget.json'), 'utf8'))
  const report = measureBundle(join(repoRoot, 'apps/renderer/dist'))
  const result = evaluateBundle(report, budget)
  const output = join(repoRoot, 'apps/renderer/coverage/bundle-report.json')
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`)
  console.log(
    `Bundle report: ${report.files} app JS/CSS assets, total ${report.totalGzipKb} KiB gzip, largest ${report.largestChunk?.file ?? 'n/a'} ${report.largestChunk?.gzipKb ?? 0} KiB, markdown vendor ${report.markdownVendorGzipKb} KiB; Shiki on-demand ${report.shikiOnDemand.files} assets, ${report.shikiOnDemand.gzipKb} KiB excluded`,
  )
  if (!result.passed) {
    console.error('Bundle budget failed:')
    for (const violation of result.violations) console.error(`- ${violation}`)
    process.exit(1)
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main()
