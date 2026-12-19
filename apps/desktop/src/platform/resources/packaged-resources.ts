/** Build and runtime share filenames; callers retain their own entrypoint-relative resolution. */
export const workerResources = {
  process: { source: 'src/platform/process/process-worker.ts', file: 'process-worker.cjs', format: 'cjs' },
  ptc: { source: 'src/execution/ptc/ptc-worker.ts', file: 'ptc-process.cjs', format: 'cjs' },
  workflow: { source: 'src/automation/workflows/workflow-worker.ts', file: 'workflow-process.cjs', format: 'cjs' },
  speech: { source: 'src/capabilities/speech/speech-worker.ts', file: 'speech-worker.cjs', format: 'cjs' },
  sandboxWindows: { source: 'src/platform/sandbox/windows/runner.ts', file: 'sandbox-windows.cjs', format: 'cjs' },
  csvPreview: { source: 'src/resources/preview/csv-preview-worker.ts', file: 'csv-preview-worker.js', format: 'esm' },
} as const

/** Static files copied into packaged resources with unpack flags. */
export const staticResources = {
  sandboxLicense: { source: 'src/platform/sandbox/windows/LICENSE', file: 'sandbox/LICENSE-DSH', unpack: false },
  xlsxPreview: { source: 'src/resources/preview/xlsx-preview.py', file: 'xlsx-preview.py', unpack: true },
} as const

/** Entry points compiled as standalone runtime or plugin modules. */
export const moduleResources = {
  runtime: { source: 'src/execution/runtime/runtime-worker.ts', file: 'runtime.js' },
  plugin: { source: 'src/app/builtin-plugin.ts', file: 'plugins/general-host.js' },
} as const
