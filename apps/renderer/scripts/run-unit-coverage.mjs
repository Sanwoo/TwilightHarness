#!/usr/bin/env node
/** Renderer unit coverage wrapper: avoids shell-dependent glob quoting across platforms. */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const rendererRoot = dirname(dirname(fileURLToPath(import.meta.url)))
process.chdir(rendererRoot)
rmSync('coverage/unit', { recursive: true, force: true })
mkdirSync('coverage/unit', { recursive: true })
const tests = readdirSync('test')
  .filter((name) => name.endsWith('.test.ts'))
  .sort()
  .map((name) => join('test', name))
const result = spawnSync(
  process.execPath,
  [
    '--enable-source-maps',
    '--test',
    '--experimental-test-coverage',
    '--test-coverage-include=src/**/*.ts',
    '--test-coverage-include=src/**/*.tsx',
    '--test-coverage-lines=67',
    '--test-coverage-branches=74',
    '--test-coverage-functions=44',
    '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    '--test-reporter=lcov',
    '--test-reporter-destination=coverage/unit/lcov.info',
    ...tests,
  ],
  { stdio: 'inherit' },
)
process.exitCode = result.status ?? 1
