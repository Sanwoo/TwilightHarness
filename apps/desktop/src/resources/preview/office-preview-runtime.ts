import { parseDto } from '@workspace/shared/common'
import { SpreadsheetPreviewSchema, previewLimits, type SpreadsheetPreview } from '@workspace/shared/resources'
import { LRUCache } from 'lru-cache'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Type } from 'typebox'
import { staticResources } from '../../app/packaged-resources.ts'
import { runRuntimeCommand, runtimeEnvironment } from '../../platform/primary-runtime/runtime-commands.ts'
import { runtimeLockDigest, runtimeVersions } from '../../platform/primary-runtime/runtime-definition.ts'
import type { RuntimeResolver } from '../../platform/primary-runtime/runtime-resolver.ts'
import { unpackedPath } from '../../storage/asar-path.ts'
import { FilePreviewError } from './file-preview-error.ts'

interface ConvertedPreview {
  directory: string
  output: string
  missingFonts: string[]
  bytes: number
}
export interface OfficePreviewRuntime {
  read: (
    source: { bytes: Buffer; version: string },
    path: string,
    session: string,
    check: () => void,
    signal: AbortSignal,
  ) => Promise<{ pdf: Buffer; missingFonts: string[] } | { workbook: SpreadsheetPreview }>
  close: () => Promise<void>
}
const fontReply = Type.Object({ missingFonts: Type.Array(Type.String({ maxLength: 256 }), { maxItems: 1000 }) }, { additionalProperties: true })

/** Window-owned conversions only retain bounded outputs in the application's private temporary directory. */
export const createOfficePreviewRuntime = (runtime: Pick<RuntimeResolver, 'resolve'>): OfficePreviewRuntime => {
  const lifetime = new AbortController()
  const evictions: ConvertedPreview[] = []
  const cache = new LRUCache<string, ConvertedPreview>({
    max: 8,
    maxSize: 64 * 1024 * 1024,
    sizeCalculation: (entry) => entry.bytes,
    disposeAfter: (entry): void => {
      evictions.push(entry)
    },
  })
  const jobs = new Set<Promise<unknown>>()
  let converting = 0
  let root: Promise<string> | undefined
  let closing: Promise<void> | undefined
  const read: OfficePreviewRuntime['read'] = async (source, path, session, check, caller) => {
    const deadline = new AbortController()
    const signal = AbortSignal.any([caller, lifetime.signal, deadline.signal])
    signal.throwIfAborted()
    const extension = path.split('.').at(-1)!.toLowerCase()
    const spreadsheet = extension === 'xlsx' || extension === 'xls'
    const key = createHash('sha256')
      .update(JSON.stringify([session, path, source.version, runtimeLockDigest, runtimeVersions.office, runtimeVersions.python, 'preview-1']))
      .digest('hex')
    let decoded: Awaited<ReturnType<OfficePreviewRuntime['read']>> | undefined
    let entry = cache.peek(key)
    check()
    if (entry) cache.get(key)
    else {
      if (converting >= 2) throw new FilePreviewError('已有两个文档正在转换，请稍后重新加载。')
      converting++
      let directory: string | undefined
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const paths = await runtime.resolve().catch((cause: unknown): never => {
          throw new FilePreviewError('内置文档运行环境不可用，请在设置中检查或准备运行资源；预览不会下载引擎。', { cause })
        })
        signal.throwIfAborted()
        timer = setTimeout((): void => deadline.abort(), 60000)
        root ??= mkdtemp(join(tmpdir(), 'TwilightHarness-preview-'))
        directory = await mkdtemp(join(await root, 'convert-'))
        await mkdir(join(directory, 'home'), { mode: 0o700 })
        const env = runtimeEnvironment(paths, join(directory, 'home'))
        const input = join(directory, `source.${extension}`)
        await writeFile(input, source.bytes, { flag: 'wx', mode: 0o600, signal })
        let extractedSource = input
        let missingFonts: string[] = []
        if (extension !== 'xlsx') {
          const converted = join(directory, spreadsheet ? 'converted.xlsx' : 'converted.pdf')
          const result: unknown = JSON.parse(
            await runRuntimeCommand(
              paths.node,
              [
                paths.office,
                'convert',
                '--input',
                input,
                '--output',
                converted,
                '--timeout-ms',
                '60000',
                '--max-input-bytes',
                String(previewLimits.fileBytes),
                '--max-output-bytes',
                String(previewLimits.fileBytes),
              ],
              directory,
              env,
              signal,
            ),
          )
          missingFonts = parseDto(fontReply, result).missingFonts
          extractedSource = converted
        }
        const output = spreadsheet ? join(directory, 'workbook.json') : extractedSource
        if (spreadsheet) {
          const parsing = AbortSignal.timeout(15000)
          try {
            await runRuntimeCommand(
              paths.python,
              ['-I', '-B', unpackedPath(fileURLToPath(new URL(`../../${staticResources.xlsxPreview.file}`, import.meta.url))), extractedSource, output],
              directory,
              env,
              AbortSignal.any([signal, parsing]),
            )
          } catch (cause) {
            if (parsing.aborted && !signal.aborted) throw new FilePreviewError('工作簿解析超时（15 秒），可重新加载或用系统应用打开。', { cause })
            throw cause
          }
        }
        const info = await stat(output)
        if (!info.isFile() || info.size > previewLimits.fileBytes) throw new FilePreviewError('转换输出超过 32 MiB 预览上限或不是有效文件。')
        check()
        signal.throwIfAborted()
        await rm(input)
        if (spreadsheet && extractedSource !== input) await rm(extractedSource)
        await rm(join(directory, 'home'), { recursive: true, force: true })
        entry = { directory, output, missingFonts, bytes: info.size }
        // Validate before caching; failed or cancelled conversions are never reusable.
        const bytes = await readFile(output, { signal })
        if (spreadsheet) decoded = { workbook: parseDto(SpreadsheetPreviewSchema, JSON.parse(bytes.toString('utf8'))) }
        else {
          assertPreviewPdf(bytes)
          decoded = { pdf: bytes, missingFonts }
        }
        check()
        signal.throwIfAborted()
        const retained = cache.peek(key)
        if (retained) {
          await rm(directory, { recursive: true, force: true })
          entry = retained
          decoded = undefined
        } else cache.set(key, entry)
        directory = undefined
        // Eviction is synchronous, but the accepting read still owns and awaits filesystem cleanup.
        while (evictions.length) await rm(evictions.shift()!.directory, { recursive: true, force: true })
      } catch (cause) {
        if (directory) await rm(directory, { recursive: true, force: true })
        caller.throwIfAborted()
        lifetime.signal.throwIfAborted()
        if (deadline.signal.aborted || (cause instanceof Error && /"code":"timeout"/u.test(cause.message))) throw new FilePreviewError('文档转换超时（60 秒），可重新加载或用系统应用打开。', { cause })
        if (cause instanceof FilePreviewError) throw cause
        check()
        throw new FilePreviewError(
          spreadsheet ? '工作簿提取失败：文件损坏、加密、格式无效或超过解压/单元格上限，请用系统应用检查。' : 'Office 转换失败：文件可能损坏、加密或引擎不可用，请用系统应用检查。',
          { cause },
        )
      } finally {
        clearTimeout(timer)
        converting--
      }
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
  return {
    read: (...args) => {
      const job = read(...args)
      jobs.add(job)
      void job
        .finally((): void => {
          jobs.delete(job)
        })
        .catch((): void => {})
      return job
    },
    close: (): Promise<void> => {
      lifetime.abort()
      return (closing ??= Promise.allSettled([...jobs]).then(async (): Promise<void> => {
        if (root) await rm(await root, { recursive: true, force: true })
        cache.clear()
        evictions.length = 0
      }))
    },
  }
}

export const assertPreviewPdf = (bytes: Buffer): void => {
  if (!bytes.subarray(0, 1024).includes(Buffer.from('%PDF-')) || !bytes.subarray(-2048).includes(Buffer.from('%%EOF'))) throw new FilePreviewError('文件不是完整的 PDF，无法使用原生预览。')
}
