import { baseConfig } from '@workspace/eslint-config/base'

/** @type {import("eslint").Linter.Config[]} */
const config = [
  ...baseConfig,
  {
    files: ['scripts/**/*.{js,mjs,cjs,ts}'],
    languageOptions: {
      globals: { process: 'readonly', console: 'readonly', Buffer: 'readonly', URL: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly' },
    },
  },
  {
    ignores: ['apps/**', 'packages/**', 'node_modules/**', 'dist/**', 'build/**', 'coverage/**', 'release/**', '.desktop-stage/**', '.runtime/**', '.pnpm-store/**', '.turbo/**'],
  },
]

export default config
