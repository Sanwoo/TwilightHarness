import { beforeEach, expect, test, vi } from 'vitest'
import { highlightCode, resetCodeHighlighter, supportsLanguage } from '../../src/workbench/markdown/code-highlighter.ts'

const shikiSpy = vi.hoisted(() => ({
  coreCreates: 0,
  coreFail: false,
  loads: new Map<string, number>(),
  failures: new Set<string>(),
  delayCore: false,
  coreWaiters: [] as Array<() => void>,
  delayLanguage: false,
  languageWaiters: [] as Array<() => void>,
}))

vi.mock('shiki/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('shiki/core')>()
  return {
    ...actual,
    createHighlighterCore: async (options: Parameters<typeof actual.createHighlighterCore>[0]) => {
      shikiSpy.coreCreates += 1
      if (shikiSpy.delayCore) await new Promise<void>((resolve) => shikiSpy.coreWaiters.push(resolve))
      if (shikiSpy.coreFail) throw new Error('simulated core failure')
      const core = await actual.createHighlighterCore(options)
      const loadLanguage = core.loadLanguage.bind(core)
      core.loadLanguage = async (...languages) => {
        const names = languages.flatMap((language): string[] => {
          if (typeof language === 'string') return [language]
          if (Array.isArray(language)) return language.map((item) => item.name)
          const name = (language as { name?: unknown }).name
          return typeof name === 'string' ? [name] : []
        })
        names.forEach((name) => shikiSpy.loads.set(name, (shikiSpy.loads.get(name) ?? 0) + 1))
        if (shikiSpy.delayLanguage) await new Promise<void>((resolve) => shikiSpy.languageWaiters.push(resolve))
        const failed = names.find((name) => shikiSpy.failures.has(name))
        if (failed) throw new Error(`simulated grammar failure: ${failed}`)
        return loadLanguage(...languages)
      }
      return core
    },
  }
})

beforeEach(() => {
  shikiSpy.coreCreates = 0
  shikiSpy.coreFail = false
  shikiSpy.loads = new Map()
  shikiSpy.failures = new Set()
  shikiSpy.delayCore = false
  shikiSpy.coreWaiters = []
  shikiSpy.delayLanguage = false
  shikiSpy.languageWaiters = []
  resetCodeHighlighter()
})

test('Shiki runtime loads lazily only when a supported block highlights', async () => {
  expect(supportsLanguage('ts')).toBe(true)
  expect(shikiSpy.coreCreates).toBe(0)
  const lines = await highlightCode('const answer = 42', 'ts')
  expect(
    lines
      ?.flat()
      .map((token) => token.content)
      .join(''),
  ).toBe('const answer = 42')
  expect(lines?.flat().some((token) => !!token.color)).toBe(true)
  expect(shikiSpy.coreCreates).toBe(1)
})

test('concurrent requests share one engine and one grammar load while cached languages stay loaded', async () => {
  const [first, second, third] = await Promise.all([highlightCode('const a = 1', 'typescript'), highlightCode('const b = 2', 'typescript'), highlightCode('const c = 3', 'tsx')])
  expect(
    first
      ?.flat()
      .map((token) => token.content)
      .join(''),
  ).toBe('const a = 1')
  expect(
    second
      ?.flat()
      .map((token) => token.content)
      .join(''),
  ).toBe('const b = 2')
  expect(
    third
      ?.flat()
      .map((token) => token.content)
      .join(''),
  ).toBe('const c = 3')
  expect(shikiSpy.coreCreates).toBe(1)
  expect(shikiSpy.loads.get('typescript')).toBe(1)
  expect(shikiSpy.loads.get('tsx')).toBe(1)

  await highlightCode('let again = 4', 'typescript')
  expect(shikiSpy.coreCreates).toBe(1)
  expect(shikiSpy.loads.get('typescript')).toBe(1)
})

test('failed engine and grammar loads evict their cached requests so retries succeed', async () => {
  shikiSpy.coreFail = true
  await expect(highlightCode('const x = 1', 'typescript')).rejects.toThrow('simulated core failure')
  expect(shikiSpy.coreCreates).toBe(1)
  shikiSpy.coreFail = false
  const recovered = await highlightCode('const x = 1', 'typescript')
  expect(
    recovered
      ?.flat()
      .map((token) => token.content)
      .join(''),
  ).toBe('const x = 1')
  expect(shikiSpy.coreCreates).toBe(2)

  shikiSpy.failures.add('python')
  await expect(highlightCode('print(1)', 'python')).rejects.toThrow('simulated grammar failure: python')
  expect(shikiSpy.loads.get('python')).toBe(1)
  shikiSpy.failures.delete('python')
  const retried = await highlightCode('print(1)', 'python')
  expect(
    retried
      ?.flat()
      .map((token) => token.content)
      .join(''),
  ).toBe('print(1)')
  expect(shikiSpy.loads.get('python')).toBe(2)

  resetCodeHighlighter()
  await highlightCode('const y = 2', 'typescript')
  expect(shikiSpy.coreCreates).toBe(3)
})

test('reset during the lazy runtime import rejects stale work without poisoning the next load', async () => {
  const stale = highlightCode('const stale = 1', 'typescript')
  resetCodeHighlighter()
  await expect(stale).rejects.toThrow('Shiki runtime was reset')
  const fresh = await highlightCode('const fresh = 2', 'typescript')
  expect(
    fresh
      ?.flat()
      .map((token) => token.content)
      .join(''),
  ).toBe('const fresh = 2')
  expect(shikiSpy.coreCreates).toBe(1)
})

test('reset while core creation is pending discards the stale core and keeps a single fresh cache entry', async () => {
  shikiSpy.delayCore = true
  const stale = highlightCode('const stale = 1', 'typescript')
  await expect.poll(() => shikiSpy.coreWaiters.length).toBe(1)
  resetCodeHighlighter()
  const fresh = highlightCode('const fresh = 2', 'typescript')
  await expect.poll(() => shikiSpy.coreWaiters.length).toBe(2)
  shikiSpy.delayCore = false
  const staleRejection = expect(stale).rejects.toThrow('Shiki runtime was reset')
  shikiSpy.coreWaiters[1]!()
  await expect(fresh).resolves.toBeTruthy()
  shikiSpy.coreWaiters[0]!()
  await staleRejection
  expect(shikiSpy.coreCreates).toBe(2)
  const cached = await highlightCode('const cached = 3', 'typescript')
  expect(
    cached
      ?.flat()
      .map((token) => token.content)
      .join(''),
  ).toBe('const cached = 3')
  expect(shikiSpy.coreCreates).toBe(2)
  expect(shikiSpy.loads.get('typescript')).toBe(1)
})

test('reset during grammar loading does not evict the newer language request', async () => {
  shikiSpy.delayLanguage = true
  const stale = highlightCode('const stale = 1', 'typescript')
  await expect.poll(() => shikiSpy.languageWaiters.length).toBe(1)
  resetCodeHighlighter()
  const fresh = highlightCode('const fresh = 2', 'typescript')
  await expect.poll(() => shikiSpy.coreCreates).toBe(2)
  await expect.poll(() => shikiSpy.languageWaiters.length).toBe(2)
  shikiSpy.delayLanguage = false
  const staleRejection = expect(stale).rejects.toThrow('Shiki runtime was reset')
  shikiSpy.languageWaiters[0]!()
  await staleRejection
  shikiSpy.languageWaiters[1]!()
  await expect(fresh).resolves.toBeTruthy()
  const again = await highlightCode('const again = 3', 'typescript')
  expect(
    again
      ?.flat()
      .map((token) => token.content)
      .join(''),
  ).toBe('const again = 3')
  expect(shikiSpy.coreCreates).toBe(2)
  expect(shikiSpy.loads.get('typescript')).toBe(2)
})
