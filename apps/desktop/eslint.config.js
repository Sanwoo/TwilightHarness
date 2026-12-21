import { baseConfig } from '@workspace/eslint-config/base'

/** @type {import('eslint').Linter.Config[]} */
export default [
  ...baseConfig,
  { ignores: ['dist/**', '.harness/**', '.runtime/**'] },
  {
    files: ['**/*.ts'],
    languageOptions: {
      globals: { console: 'readonly', process: 'readonly', Buffer: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly', URL: 'readonly' },
    },
  },
]
