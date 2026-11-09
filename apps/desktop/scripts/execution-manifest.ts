export const executionEntries: [source: string, output: string, format: 'cjs' | 'esm'][] = [
  ['src/process/process-worker.ts', 'dist/process-worker.cjs', 'cjs'],
  ['src/ptc/ptc-process.ts', 'dist/ptc-process.cjs', 'cjs'],
  ['src/workflows/workflow-process.ts', 'dist/workflow-process.cjs', 'cjs'],
  ['src/speech/speech-worker.ts', 'dist/speech-worker.cjs', 'cjs'],
  ['src/sandbox/windows/runner.ts', 'dist/sandbox-windows.cjs', 'cjs'],
  ['src/resources/preview/csv-preview-worker.ts', 'dist/csv-preview-worker.js', 'esm'],
]
export const executionAssets: [source: string, output: string, unpack?: boolean][] = [
  ['src/sandbox/windows/LICENSE', 'dist/sandbox/LICENSE-DSH'],
  ['src/resources/preview/spreadsheet-preview.py', 'dist/spreadsheet-preview.py', true],
]
/** ESM entrypoints emitted by tsc rather than the worker bundler. */
export const executionModules: [string, string][] = [
  ['src/runtime-worker.ts', 'dist/runtime.js'],
  ['src/plugins/builtin-plugin.ts', 'dist/plugins/general-host.js'],
]
export const executionFiles: string[] = [...executionEntries, ...executionAssets, ...executionModules].map(([, output]) => output)
export const executionUnpackedFiles: string[] = [
  ...executionEntries.filter(([, , format]) => format === 'cjs').map(([, output]) => output),
  ...executionAssets.filter(([, , unpack]) => unpack).map(([, output]) => output),
]
/** Native code shares this domain directory; only executable assets need unpacking. */
export const nativeAssets: string[] = ['twilight-cua-native', 'manifest.json', 'NOTICE', 'LICENSE-DSH', 'LICENSE.cua-driver'].map((name) => `dist/native/${name}`)
export const executionUnpack: string[] = [...executionUnpackedFiles, ...nativeAssets, 'dist/trusted-skills/**']

/** These source-shaped entries are bundled separately and have no runtime importers. */
export const redundantExecutionFiles: string[] = executionEntries.flatMap(([source, output]) => {
  const emitted = source.replace(/^src\//u, 'dist/').replace(/\.ts$/u, '.js')
  return emitted === output ? [] : [emitted]
})
