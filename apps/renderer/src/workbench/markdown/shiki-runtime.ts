/**
 * Module: renderer/workbench/markdown/shiki-runtime
 * Responsibility: on-demand Shiki core, theme, grammar loaders and tokenization cache.
 * Boundary: loaded only for supported languages under the size limit; grammars map to CSS-variable theme styles.
 */
import { createCssVariablesTheme, createHighlighterCore, type HighlighterCore, type LanguageRegistration, type ThemedToken } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'

export interface HighlightToken {
  content: string
  color: string | undefined
  fontStyle: number | undefined
}

export type HighlightedLine = HighlightToken[]

type LanguageModule = () => Promise<{ default: LanguageRegistration[] }>

const languageModules: Record<string, LanguageModule> = {
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  shellscript: () => import('shiki/langs/shellscript.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  c: () => import('shiki/langs/c.mjs'),
  cpp: () => import('shiki/langs/cpp.mjs'),
  ruby: () => import('shiki/langs/ruby.mjs'),
  php: () => import('shiki/langs/php.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  xml: () => import('shiki/langs/xml.mjs'),
  dockerfile: () => import('shiki/langs/dockerfile.mjs'),
  powershell: () => import('shiki/langs/powershell.mjs'),
  lua: () => import('shiki/langs/lua.mjs'),
  graphql: () => import('shiki/langs/graphql.mjs'),
  ini: () => import('shiki/langs/ini.mjs'),
  makefile: () => import('shiki/langs/makefile.mjs'),
  kotlin: () => import('shiki/langs/kotlin.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
  scala: () => import('shiki/langs/scala.mjs'),
  dart: () => import('shiki/langs/dart.mjs'),
  r: () => import('shiki/langs/r.mjs'),
  perl: () => import('shiki/langs/perl.mjs'),
  latex: () => import('shiki/langs/latex.mjs'),
  protobuf: () => import('shiki/langs/protobuf.mjs'),
  nginx: () => import('shiki/langs/nginx.mjs'),
  regexp: () => import('shiki/langs/regexp.mjs'),
  hcl: () => import('shiki/langs/hcl.mjs'),
}

const theme = createCssVariablesTheme({ name: 'twilight', variablePrefix: '--shiki-', fontStyle: true })
let corePromise: Promise<HighlighterCore> | undefined
const languageRequests = new Map<string, Promise<HighlighterCore>>()
let runtimeGeneration = 0

const staleRuntimeError = (): Error => new Error('Shiki runtime was reset while loading')
const assertRuntimeGeneration = (generation: number): void => {
  if (generation !== runtimeGeneration) throw staleRuntimeError()
}

const createCore = (): Promise<HighlighterCore> => {
  if (!corePromise) {
    const request: Promise<HighlighterCore> = createHighlighterCore({ themes: [theme], langs: [], engine: createJavaScriptRegexEngine() }).catch((error: unknown): never => {
      if (corePromise === request) corePromise = undefined
      throw error
    })
    corePromise = request
  }
  return corePromise
}

const loadCoreLanguage = async (language: string, generation: number): Promise<HighlighterCore> => {
  const core = await createCore()
  assertRuntimeGeneration(generation)
  if (core.getLoadedLanguages().includes(language)) return core
  const loader = languageModules[language]
  if (!loader) throw new Error(`Unsupported language: ${language}`)
  const module = await loader()
  assertRuntimeGeneration(generation)
  await core.loadLanguage(...module.default)
  assertRuntimeGeneration(generation)
  if (!core.getLoadedLanguages().includes(language)) throw new Error(`Language grammar did not register: ${language}`)
  return core
}

const ensureLanguage = (language: string): Promise<HighlighterCore> => {
  const generation = runtimeGeneration
  const existing = languageRequests.get(language)
  if (existing) return existing
  const request = loadCoreLanguage(language, generation).catch((error: unknown): never => {
    if (languageRequests.get(language) === request) languageRequests.delete(language)
    throw error
  })
  languageRequests.set(language, request)
  return request
}

const styledTokens = (tokens: ThemedToken[]): HighlightToken[] =>
  tokens.map((token) => ({
    content: token.content,
    color: token.color,
    fontStyle: token.fontStyle,
  }))

/** Highlight a normalized language with shared engine and per-language request caching. */
export const highlightWithRuntime = async (source: string, language: string): Promise<HighlightedLine[]> => {
  const generation = runtimeGeneration
  const core = await ensureLanguage(language)
  assertRuntimeGeneration(generation)
  const result = core.codeToTokens(source, { lang: language, theme: 'twilight' })
  return result.tokens.map(styledTokens)
}

/** Drop cached core and grammar requests; failed or stale loads never evict newer entries. */
export const resetRuntime = (): void => {
  runtimeGeneration += 1
  corePromise = undefined
  languageRequests.clear()
}
