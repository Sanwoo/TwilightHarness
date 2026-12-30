import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { CompilerErrorDetail, ErrorCategory, type LoggerEvent } from 'babel-plugin-react-compiler'
import { compilerExclude, compilerLogger, isShadcnComponentPath } from '../vite.config.ts'

const compileError = (reason: string, line = 12): LoggerEvent => ({
  kind: 'CompileError',
  fnLoc: { start: { line, column: 0, index: 0 }, end: { line, column: 1, index: 1 }, filename: 'component.tsx', identifierName: null },
  detail: new CompilerErrorDetail({ category: ErrorCategory.Syntax, reason, loc: null }),
})

const compileSkip: LoggerEvent = { kind: 'CompileSkip', fnLoc: null, reason: 'optional-chain', loc: null }

const excluded = (filename: string): boolean => compilerExclude.some((pattern) => pattern.test(filename))

test('shadcn path matching handles POSIX and Windows separators while leaving other shared UI source compiled', (): void => {
  assert.equal(isShadcnComponentPath('/repo/packages/ui/src/components/button.tsx'), true)
  assert.equal(isShadcnComponentPath('C:\\repo\\packages\\ui\\src\\components\\button.tsx'), true)
  assert.equal(isShadcnComponentPath('/repo/packages/ui/src/composites/select-control.tsx'), false)
  assert.equal(isShadcnComponentPath('/repo/packages/ui/src/hooks/use-media-query.ts'), false)
  assert.equal(isShadcnComponentPath('/repo/apps/renderer/src/app.tsx'), false)

  assert.equal(excluded('/repo/apps/renderer/node_modules/react/index.js'), true)
  assert.equal(excluded('\0rolldown/runtime.js'), true)
  assert.equal(excluded('/repo/packages/ui/src/components/button.tsx'), true)
  assert.equal(excluded('C:\\repo\\packages\\ui\\src\\components\\button.tsx'), true)
  assert.equal(excluded('/repo/apps/renderer/src/app.tsx'), false)
  assert.equal(excluded('/repo/packages/ui/src/composites/select-control.tsx'), false)
})

test('compiler logger records non-shadcn compile errors and ignores shadcn paths and compile skips', (t): void => {
  const warn = mock.method(console, 'warn', () => {})
  t.after(() => warn.mock.restore())

  compilerLogger.logEvent('/repo/packages/ui/src/components/button.tsx', compileError('shadcn failure'))
  compilerLogger.logEvent('C:\\repo\\packages\\ui\\src\\components\\button.tsx', compileError('windows shadcn failure'))
  compilerLogger.logEvent('/repo/apps/renderer/src/app.tsx', compileSkip)
  compilerLogger.logEvent('/repo/packages/ui/src/composites/select-control.tsx', compileSkip)
  compilerLogger.logEvent(null, compileError('missing filename'))
  assert.equal(warn.mock.callCount(), 0)

  compilerLogger.logEvent('/repo/apps/renderer/src/app.tsx', compileError('unsupported syntax'))
  assert.equal(warn.mock.callCount(), 1)
  assert.deepEqual(warn.mock.calls[0]?.arguments, ['[react-compiler] /repo/apps/renderer/src/app.tsx:12 unsupported syntax'])

  compilerLogger.logEvent('/repo/packages/ui/src/composites/select-control.tsx', compileError('composite failure', 4))
  assert.equal(warn.mock.callCount(), 2)
  assert.deepEqual(warn.mock.calls[1]?.arguments, ['[react-compiler] /repo/packages/ui/src/composites/select-control.tsx:4 composite failure'])
})
