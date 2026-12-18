import { baseConfig } from '@workspace/eslint-config/base'

/** @type {import("eslint").Linter.Config[]} */
const config = [
  ...baseConfig,
  {
    ignores: ['apps/**', 'packages/**', 'node_modules/**', 'dist/**', 'build/**', 'coverage/**', 'release/**', '.desktop-stage/**', '.runtime/**', '.pnpm-store/**', '.turbo/**'],
  },
]

export default config
