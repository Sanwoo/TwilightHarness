import { moduleResources, staticResources, workerResources } from '../src/platform/resources/packaged-resources.ts'

export const executionEntries: { source: string; output: string; format: 'cjs' | 'esm' }[] = Object.values(workerResources).map(({ source, file, format }) => ({
  source,
  output: `dist/${file}`,
  format,
}))
export const executionAssets: { source: string; output: string; unpack?: boolean }[] = Object.values(staticResources).map(({ source, file, unpack }) => ({ source, output: `dist/${file}`, unpack }))
/** ESM entrypoints emitted by tsc rather than the worker bundler. */
export const executionModules: { source: string; output: string }[] = Object.values(moduleResources).map(({ source, file }) => ({ source, output: `dist/${file}` }))
export const executionFiles: string[] = [...executionEntries, ...executionAssets, ...executionModules].map(({ output }) => output)
export const executionUnpackedFiles: string[] = [
  ...executionEntries.filter(({ format }) => format === 'cjs').map(({ output }) => output),
  ...executionAssets.filter(({ unpack }) => unpack).map(({ output }) => output),
]
/** Only fixed native assets need unpacking; application modules remain inside the archive. */
export const nativeAssets: string[] = ['twilight-cua-native', 'manifest.json', 'NOTICE', 'LICENSE-DSH', 'LICENSE.cua-driver'].map((name) => `dist/native/${name}`)
export const executionUnpack: string[] = [...executionUnpackedFiles, ...nativeAssets, 'dist/trusted-skills/**']

/** These source-shaped entries are bundled separately and have no runtime importers. */
export const redundantExecutionFiles: string[] = executionEntries.flatMap(({ source, output }) => {
  const emitted = source.replace(/^src\//u, 'dist/').replace(/\.ts$/u, '.js')
  return emitted === output ? [] : [emitted]
})
