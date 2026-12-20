#!/usr/bin/env node
/** Renderer bundle budget gate: gzip size of JS/CSS assets derived from the Vite manifest. */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Measure unique manifest JS/CSS outputs and return gzip sizes in KiB. */
export const measureBundle = (distDir) => {
  const manifestPath = join(distDir, '.vite/manifest.json')
  if (!existsSync(manifestPath)) throw new Error(`Missing Vite manifest: ${manifestPath}`)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const names = new Set()
  for (const entry of Object.values(manifest)) {
    if (entry.file && /\.(?:js|css)$/u.test(entry.file)) names.add(entry.file)
    for (const file of entry.css ?? []) if (/\.css$/u.test(file)) names.add(file)
  }
  const files = new Map()
  for (const file of names) {
    const path = join(distDir, file)
    if (!existsSync(path)) continue
    const raw = readFileSync(path)
    files.set(file, { key: file, rawBytes: raw.length, gzipBytes: gzipSync(raw, { level: 9 }).length })
  }
  const assets = [...files.entries()].map(([file, metadata]) => ({ file, ...metadata })).sort((left, right) => right.gzipBytes - left.gzipBytes)
  const totalGzipKb = assets.reduce((sum, asset) => sum + asset.gzipBytes, 0) / 1024
  const markdownVendor = assets.filter((asset) => /markdown-vendor-/u.test(asset.file))
  return {
    files: assets.length,
    totalGzipKb: Number(totalGzipKb.toFixed(1)),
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
    `Bundle report: ${report.files} JS/CSS assets, total ${report.totalGzipKb} KiB gzip, largest ${report.largestChunk?.file ?? 'n/a'} ${report.largestChunk?.gzipKb ?? 0} KiB, markdown vendor ${report.markdownVendorGzipKb} KiB`,
  )
  if (!result.passed) {
    console.error('Bundle budget failed:')
    for (const violation of result.violations) console.error(`- ${violation}`)
    process.exit(1)
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main()
