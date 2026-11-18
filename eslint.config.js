import { baseConfig } from '@workspace/eslint-config/base'

/** @type {import("eslint").Linter.Config[]} */
const config = [
  ...baseConfig,
  {
    ignores: ['apps/**', 'packages/**', 'node_modules/**', 'dist/**', 'build/**', '.turbo/**'],
  },
]

export default config
