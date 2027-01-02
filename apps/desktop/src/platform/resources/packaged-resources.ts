/** Build and runtime share filenames; callers retain their own entrypoint-relative resolution. */
export const workerResources = {
  process: { source: 'src/platform/process/process-worker.ts', file: 'process-worker.cjs', format: 'cjs' },
  ptc: { source: 'src/execution/ptc/ptc-worker.ts', file: 'ptc-process.cjs', format: 'cjs' },
  codemodeWorker: { source: 'src/execution/ptc/codemode-worker.ts', file: 'codemode-worker.cjs', format: 'cjs' },
  nativeHelper: { source: 'src/capabilities/native/agent-desktop-helper.ts', file: 'agent-desktop-helper.cjs', format: 'cjs' },
  workflow: { source: 'src/automation/workflows/workflow-worker.ts', file: 'workflow-process.cjs', format: 'cjs' },
  speech: { source: 'src/capabilities/speech/speech-worker.ts', file: 'speech-worker.cjs', format: 'cjs' },
  sandboxSession: { source: 'src/platform/sandbox/sandbox-session-worker.ts', file: 'sandbox-session.cjs', format: 'cjs' },
  csvPreview: { source: 'src/resources/preview/csv-preview-worker.ts', file: 'csv-preview-worker.js', format: 'esm' },
} as const

/** Static files copied into packaged resources with unpack flags. */
export const staticResources = {
  packageLicenses: { source: 'src/platform/resources/THIRD-PARTY-NOTICES.md', file: 'THIRD-PARTY-NOTICES.md', unpack: false },
  srtVendorNotices: { source: 'src/platform/resources/SRT-VENDOR-NOTICES.md', file: 'SRT-VENDOR-NOTICES.md', unpack: false },
  xlsxPreview: { source: 'src/resources/preview/xlsx-preview.py', file: 'xlsx-preview.py', unpack: true },
} as const

/** Entry points compiled as standalone runtime or plugin modules. */
export const moduleResources = {
  runtime: { source: 'src/execution/runtime/runtime-worker.ts', file: 'runtime.js' },
} as const
