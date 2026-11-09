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
      entry: [
        'src/preload.ts',
        'src/runtime-worker.ts',
        'src/plugins/builtin-plugin.ts',
        'src/process/process-worker.ts',
        'src/ptc/ptc-process.ts',
        'src/workflows/workflow-process.ts',
        'src/speech/speech-worker.ts',
        'src/sandbox/windows/runner.ts',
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
      // PreferencesSchema remains an intentional public compatibility alias.
      ignoreIssues: {
        'src/common/local.ts': ['duplicates'],
      },
    },
    'packages/contracts': {
      entry: ['test/*.test.ts'],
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
