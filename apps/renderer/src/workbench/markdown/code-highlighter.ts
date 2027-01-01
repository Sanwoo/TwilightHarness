/**
 * Module: renderer/workbench/markdown/code-highlighter
 * Responsibility: lazy Shiki highlighting entry point with language aliases, size bounds and runtime cache reset.
 * Boundary: the Shiki runtime and grammars load only after a supported visible block requests highlighting.
 */
export const highlightLimit = 32000

export interface HighlightToken {
  content: string
  color: string | undefined
  fontStyle: number | undefined
}

export type HighlightedLine = HighlightToken[]

const languageNames = [
  'typescript',
  'tsx',
  'javascript',
  'jsx',
  'json',
  'shellscript',
  'python',
  'css',
  'html',
  'markdown',
  'yaml',
  'sql',
  'rust',
  'go',
  'diff',
  'java',
  'c',
  'cpp',
  'ruby',
  'php',
  'toml',
  'xml',
  'dockerfile',
  'powershell',
  'lua',
  'graphql',
  'ini',
  'makefile',
  'kotlin',
  'swift',
  'scala',
  'dart',
  'r',
  'perl',
  'latex',
  'protobuf',
  'nginx',
  'regexp',
  'hcl',
] as const

const languageAliases: Record<string, string> = {
  ts: 'typescript',
  cts: 'typescript',
  mts: 'typescript',
  js: 'javascript',
  cjs: 'javascript',
  mjs: 'javascript',
  jsonc: 'json',
  sh: 'shellscript',
  bash: 'shellscript',
  shell: 'shellscript',
  zsh: 'shellscript',
  py: 'python',
  yml: 'yaml',
  md: 'markdown',
  htm: 'html',
  rb: 'ruby',
  proto: 'protobuf',
  docker: 'dockerfile',
  'docker-file': 'dockerfile',
  ps1: 'powershell',
  pwsh: 'powershell',
  tex: 'latex',
  gql: 'graphql',
  cc: 'cpp',
  cxx: 'cpp',
  h: 'c',
  hpp: 'cpp',
  rs: 'rust',
  golang: 'go',
  make: 'makefile',
  mk: 'makefile',
  scss: 'css',
  less: 'css',
  json5: 'json',
}

const supportedLanguages = new Set<string>(languageNames)

const normalizeLanguage = (language: string): string | undefined => {
  const value = language.trim().toLowerCase()
  if (!value || value === 'text' || value === 'plaintext' || value === 'txt') return undefined
  const mapped = languageAliases[value] ?? value
  return supportedLanguages.has(mapped) ? mapped : undefined
}

type RuntimeModule = typeof import('./shiki-runtime.ts')
let runtimePromise: Promise<RuntimeModule> | undefined
let runtimeModule: RuntimeModule | undefined
let runtimeGeneration = 0

const loadRuntime = (): Promise<RuntimeModule> => {
  if (runtimeModule) return Promise.resolve(runtimeModule)
  if (!runtimePromise) {
    const generation = runtimeGeneration
    runtimePromise = import('./shiki-runtime.ts')
      .then((module) => {
        if (generation === runtimeGeneration) runtimeModule = module
        return module
      })
      .catch((error: unknown): never => {
        if (generation === runtimeGeneration) runtimePromise = undefined
        throw error
      })
  }
  return runtimePromise
}

/** Highlight one source string after lazy grammar loading; resolves to null for unsupported input. */
export const highlightCode = async (source: string, language: string): Promise<HighlightedLine[] | null> => {
  const normalized = normalizeLanguage(language)
  if (!normalized || source.length > highlightLimit) return null
  const generation = runtimeGeneration
  const runtime = await loadRuntime()
  if (generation !== runtimeGeneration) throw new Error('Shiki runtime was reset while loading')
  return runtime.highlightWithRuntime(source, normalized)
}

/** Whether a language label maps to a bundled lazy grammar. */
export const supportsLanguage = (language: string): boolean => normalizeLanguage(language) !== undefined

/** Release the shared engine and runtime chunk cache so a later retry starts cleanly. */
export const resetCodeHighlighter = (): void => {
  runtimeGeneration += 1
  runtimePromise = undefined
  runtimeModule?.resetRuntime()
  runtimeModule = undefined
}
