/**
 * Module: resources/preview/office-preview-conversion
 * Responsibility: run bounded Office/Workbook conversions, validate output and cache window-owned previews.
 * Boundary: conversion outputs stay in the private temporary directory; only verified previews enter the cache.
 */
import { parseDto } from '@workspace/shared/common'
import { SpreadsheetPreviewSchema, previewLimits, type SpreadsheetPreview } from '@workspace/shared/resources'
import type { LRUCache } from 'lru-cache'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Type } from 'typebox'
import { staticResources } from '../../platform/resources/packaged-resources.ts'
import { runRuntimeCommand, runtimeEnvironment } from '../../platform/primary-runtime/runtime-commands.ts'
import { runtimeLockDigest, runtimeVersions } from '../../platform/primary-runtime/runtime-definition.ts'
import type { RuntimeResolver } from '../../platform/primary-runtime/runtime-resolver.ts'
import { unpackedPath } from '../../storage/asar-path.ts'
import { FilePreviewError } from './file-preview-error.ts'

/** One cached converted preview directory and its verified output metadata. */
export interface ConvertedPreview {
  directory: string
  output: string
  missingFonts: string[]
  bytes: number
}

/** Mutable conversion/cache state shared by one preview runtime instance. */
export interface OfficePreviewState {
  runtime: Pick<RuntimeResolver, 'resolve'>
  lifetime: AbortController
  evictions: ConvertedPreview[]
  cache: LRUCache<string, ConvertedPreview>
  converting: number
  root: Promise<string> | undefined
}

type PreviewResult = { pdf: Buffer; missingFonts: string[] } | { workbook: SpreadsheetPreview }
type ResolvedPreviewPaths = Awaited<ReturnType<RuntimeResolver['resolve']>>
interface ConversionWorkspace {
  directory: string
  input: string
  env: ReturnType<typeof runtimeEnvironment>
}
interface PreviewConversionOptions {
  source: { bytes: Buffer; version: string }
  extension: string
  spreadsheet: boolean
  key: string
  check: () => void
  caller: AbortSignal
  signal: AbortSignal
  deadline: AbortController
}

const fontReply = Type.Object({ missingFonts: Type.Array(Type.String({ maxLength: 256 }), { maxItems: 1000 }) }, { additionalProperties: true })

const pdfHeader = '%PDF-'
const pdfFooter = '%%EOF'

/** Reject a preview payload unless it contains both PDF header and footer markers. */
export const assertPreviewPdf = (bytes: Buffer): void => {
  if (!bytes.subarray(0, 1024).includes(pdfHeader) || !bytes.subarray(-2048).includes(pdfFooter)) throw new FilePreviewError('文件不是完整的 PDF，无法使用原生预览。')
}

const resolvePreviewPaths = async (runtime: Pick<RuntimeResolver, 'resolve'>): Promise<ResolvedPreviewPaths> =>
  runtime.resolve().catch((cause: unknown): never => {
    throw new FilePreviewError('内置文档运行环境不可用，请在设置中检查或准备运行资源；预览不会下载引擎。', { cause })
  })

const prepareConversionWorkspace = async (
  state: OfficePreviewState,
  paths: ResolvedPreviewPaths,
  extension: string,
  bytes: Buffer,
  signal: AbortSignal,
  onDirectory: (directory: string) => void,
): Promise<ConversionWorkspace> => {
  state.root ??= mkdtemp(join(tmpdir(), 'TwilightHarness-preview-'))
  const directory = await mkdtemp(join(await state.root, 'convert-'))
  onDirectory(directory)
  await mkdir(join(directory, 'home'), { mode: 0o700 })
  const env = runtimeEnvironment(paths, join(directory, 'home'))
  const input = join(directory, `source.${extension}`)
  await writeFile(input, bytes, { flag: 'wx', mode: 0o600, signal })
  return { directory, input, env }
}

const runPreviewConversion = async (
  paths: ResolvedPreviewPaths,
  workspace: ConversionWorkspace,
  extension: string,
  spreadsheet: boolean,
  signal: AbortSignal,
): Promise<{ output: string; missingFonts: string[]; extractedSource: string }> => {
  let extractedSource = workspace.input
  let missingFonts: string[] = []
  if (extension !== 'xlsx') {
    const converted = join(workspace.directory, spreadsheet ? 'converted.xlsx' : 'converted.pdf')
    const result: unknown = JSON.parse(
      await runRuntimeCommand(
        paths.node,
        [
          paths.office,
          'convert',
          '--input',
          workspace.input,
          '--output',
          converted,
          '--timeout-ms',
          '60000',
          '--max-input-bytes',
          String(previewLimits.fileBytes),
          '--max-output-bytes',
          String(previewLimits.fileBytes),
        ],
        workspace.directory,
        workspace.env,
        signal,
      ),
    )
    missingFonts = parseDto(fontReply, result).missingFonts
    extractedSource = converted
  }
  const output = spreadsheet ? join(workspace.directory, 'workbook.json') : extractedSource
  if (spreadsheet) {
    const parsing = AbortSignal.timeout(15000)
    try {
      await runRuntimeCommand(
        paths.python,
        ['-I', '-B', unpackedPath(fileURLToPath(new URL(`../../${staticResources.xlsxPreview.file}`, import.meta.url))), extractedSource, output],
        workspace.directory,
        workspace.env,
        AbortSignal.any([signal, parsing]),
      )
    } catch (cause) {
      if (parsing.aborted && !signal.aborted) throw new FilePreviewError('工作簿解析超时（15 秒），可重新加载或用系统应用打开。', { cause })
      throw cause
    }
  }
  return { output, missingFonts, extractedSource }
}

const readConvertedOutput = async (output: string, spreadsheet: boolean, missingFonts: string[], signal: AbortSignal): Promise<PreviewResult> => {
  const bytes = await readFile(output, { signal })
  if (spreadsheet) return { workbook: parseDto(SpreadsheetPreviewSchema, JSON.parse(bytes.toString('utf8'))) }
  assertPreviewPdf(bytes)
  return { pdf: bytes, missingFonts }
}

const cleanupConvertedWorkspace = async (workspace: ConversionWorkspace, extractedSource: string, spreadsheet: boolean): Promise<void> => {
  await rm(workspace.input)
  if (spreadsheet && extractedSource !== workspace.input) await rm(extractedSource)
  await rm(join(workspace.directory, 'home'), { recursive: true, force: true })
}

const flushPreviewEvictions = async (state: OfficePreviewState): Promise<void> => {
  while (state.evictions.length) await rm(state.evictions.shift()!.directory, { recursive: true, force: true })
}

const convertAndCachePreview = async (state: OfficePreviewState, options: PreviewConversionOptions): Promise<{ entry: ConvertedPreview; decoded?: PreviewResult }> => {
  const { source, extension, spreadsheet, key, check, caller, signal, deadline } = options
  if (state.converting >= 2) throw new FilePreviewError('已有两个文档正在转换，请稍后重新加载。')
  state.converting++
  let directory: string | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const paths = await resolvePreviewPaths(state.runtime)
    signal.throwIfAborted()
    timer = setTimeout((): void => deadline.abort(), 60000)
    const workspace = await prepareConversionWorkspace(state, paths, extension, source.bytes, signal, (created): void => {
      directory = created
    })
    directory = workspace.directory
    const { output, missingFonts, extractedSource } = await runPreviewConversion(paths, workspace, extension, spreadsheet, signal)
    const info = await stat(output)
    if (!info.isFile() || info.size > previewLimits.fileBytes) throw new FilePreviewError('转换输出超过 32 MiB 预览上限或不是有效文件。')
    check()
    signal.throwIfAborted()
    await cleanupConvertedWorkspace(workspace, extractedSource, spreadsheet)
    const entry = { directory, output, missingFonts, bytes: info.size }
    // Validate before caching; failed or cancelled conversions are never reusable.
    const decoded = await readConvertedOutput(output, spreadsheet, missingFonts, signal)
    check()
    signal.throwIfAborted()
    const retained = state.cache.peek(key)
    if (retained) {
      await rm(directory, { recursive: true, force: true })
      directory = undefined
      return { entry: retained }
    }
    state.cache.set(key, entry)
    directory = undefined
    // Eviction is synchronous, but the accepting read still owns and awaits filesystem cleanup.
    await flushPreviewEvictions(state)
    return { entry, decoded }
  } catch (cause) {
    if (directory) await rm(directory, { recursive: true, force: true })
    caller.throwIfAborted()
    state.lifetime.signal.throwIfAborted()
    if (deadline.signal.aborted || (cause instanceof Error && /"code":"timeout"/u.test(cause.message))) throw new FilePreviewError('文档转换超时（60 秒），可重新加载或用系统应用打开。', { cause })
    if (cause instanceof FilePreviewError) throw cause
    check()
    throw new FilePreviewError(
      spreadsheet ? '工作簿提取失败：文件损坏、加密、格式无效或超过解压/单元格上限，请用系统应用检查。' : 'Office 转换失败：文件可能损坏、加密或引擎不可用，请用系统应用检查。',
      { cause },
    )
  } finally {
    clearTimeout(timer)
    state.converting--
  }
}

/** Read one preview request, reusing a verified cache entry or performing a bounded conversion. */
export const readOfficePreview = async (
  state: OfficePreviewState,
  source: { bytes: Buffer; version: string },
  path: string,
  session: string,
  check: () => void,
  caller: AbortSignal,
): Promise<PreviewResult> => {
  const deadline = new AbortController()
  const signal = AbortSignal.any([caller, state.lifetime.signal, deadline.signal])
  signal.throwIfAborted()
  const extension = path.split('.').at(-1)!.toLowerCase()
  const spreadsheet = extension === 'xlsx' || extension === 'xls'
  const key = createHash('sha256')
    .update(JSON.stringify([session, path, source.version, runtimeLockDigest, runtimeVersions.office, runtimeVersions.python, 'preview-1']))
    .digest('hex')
  let decoded: PreviewResult | undefined
  let entry = state.cache.peek(key)
  check()
  if (entry) state.cache.get(key)
  else {
    const result = await convertAndCachePreview(state, { source, extension, spreadsheet, key, check, caller, signal, deadline })
    entry = result.entry
    decoded = result.decoded
  }
  if (decoded) {
    check()
    signal.throwIfAborted()
    return decoded
  }
  const bytes = await readFile(entry.output, { signal })
  check()
  signal.throwIfAborted()
  return spreadsheet ? { workbook: parseDto(SpreadsheetPreviewSchema, JSON.parse(bytes.toString('utf8'))) } : { pdf: bytes, missingFonts: entry.missingFonts }
}
