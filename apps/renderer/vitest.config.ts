import babel from '@rolldown/plugin-babel'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'
import vite, { compilerExclude, compilerLogger } from './vite.config.ts'

export default defineConfig({
  // Compile app source under the React Compiler while keeping shadcn components and per-case test fixture closures untouched.
  plugins: [react(), babel({ presets: [reactCompilerPreset({ logger: compilerLogger })], exclude: [...compilerExclude, /[/\\]test[/\\]/] }), tailwindcss()],
  resolve: vite.resolve ?? {},
  optimizeDeps: {
    include: [
      'react-router',
      'zustand/react/shallow',
      'lexical',
      '@lexical/clipboard',
      '@lexical/react/LexicalComposer',
      '@lexical/react/LexicalComposerContext',
      '@lexical/react/LexicalContentEditable',
      '@lexical/react/LexicalErrorBoundary',
      '@lexical/react/LexicalHistoryPlugin',
      '@lexical/react/LexicalPlainTextPlugin',
      '@lexical/react/LexicalTypeaheadMenuPlugin',
    ],
  },
  test: {
    include: ['test/browser/**/*.test.tsx'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.d.ts'],
      reporter: ['text-summary', 'lcov'],
      reportsDirectory: 'coverage/browser',
      thresholds: {
        lines: 72,
        branches: 51,
        functions: 59,
        statements: 68,
      },
    },
    attachmentsDir: join(tmpdir(), 'TwilightHarness-browser', 'attachments'),
    browser: {
      enabled: true,
      headless: true,
      screenshotDirectory: join(tmpdir(), 'TwilightHarness-browser'),
      provider: playwright({ launchOptions: { chromiumSandbox: true } }),
      instances: [{ browser: 'chromium' }],
    },
  },
})
