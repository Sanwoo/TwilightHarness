import type { KnipConfig } from 'knip'

const config: KnipConfig = {
  // Follow CSS imports, including Tailwind's package imports with trailing source() options.
  compilers: {
    css: (text: string): string => Array.from(text.matchAll(/@import\s+['"]([^'"]+)['"]/gu), ([, specifier]) => `import '${specifier}';`).join('\n'),
  },
  workspaces: {
    '.': {
      entry: ['scripts/*.{js,ts}'],
    },
    'apps/desktop': {
      // Packaging invokes this CLI through the shared process runner.
      ignoreDependencies: ['electron-builder'],
      entry: [
        'src/preload.ts',
        'src/execution/runtime/runtime-worker.ts',
        'src/app/builtin-plugin.ts',
        'src/platform/process/process-worker.ts',
        'src/execution/ptc/ptc-worker.ts',
        'src/automation/workflows/workflow-worker.ts',
        'src/capabilities/speech/speech-worker.ts',
        'src/platform/sandbox/windows/runner.ts',
        'src/resources/preview/csv-preview-worker.ts',
        'scripts/*.ts',
        'test/*.ts',
      ],
    },
    'apps/renderer': {
      entry: ['test/**/*.{ts,tsx}'],
      project: ['src/**/*.{ts,tsx,css}', 'test/**/*.{ts,tsx}'],
      // The Vite compiler consumes Tailwind through @workspace/ui/globals.css.
      ignoreDependencies: ['tailwindcss'],
    },
    'apps/server': {
      entry: ['src/index.ts', 'test/*.test.ts', 'scripts/*.ts'],
    },
    'packages/shared': {
      entry: ['test/*.test.ts'],
      // PreferencesSchema remains an intentional public compatibility alias.
      ignoreIssues: {
        'src/shell/local.ts': ['duplicates'],
      },
    },
    'packages/ui': {
      entry: ['src/components/*.tsx', 'src/hooks/*.ts', 'src/lib/*.ts'],
      project: ['src/**/*.{ts,tsx,css}'],
    },
    'packages/eslint-config': {
      entry: ['*.js'],
    },
    'packages/typescript-config': {},
    'turbo/generators': {},
  },
  ignoreExportsUsedInFile: true,
}

export default config
