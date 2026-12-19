import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'
import vite from './vite.config.ts'

export default defineConfig({
  // Keep per-case fixture closures outside React Compiler hoisting, as in the original harness.
  plugins: [react(), tailwindcss()],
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
