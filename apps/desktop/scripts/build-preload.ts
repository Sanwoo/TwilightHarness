import { build } from 'esbuild'

// Sandboxed preload supports Electron's limited CJS require, not Node ESM.
await build({
  entryPoints: ['src/preload.ts'],
  outfile: 'dist/preload.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
  minify: true,
  keepNames: true,
})
