import { parseDto } from '@workspace/shared/common'
import { previewLimits, type PreviewCellStyle, type SpreadsheetPreview } from '@workspace/shared/resources'
import { Worker } from 'node:worker_threads'
import { Type } from 'typebox'
import { workerResources } from '../../platform/resources/packaged-resources.ts'
import { FilePreviewError } from './file-preview-error.ts'

const defaultPreviewStyle: PreviewCellStyle = {
  font: { family: 'Arial', size: 11, color: '#000000', bold: false, italic: false, underline: false, strike: false },
  fill: '#ffffff',
  borders: { top: '', right: '', bottom: '', left: '' },
  horizontal: 'left',
  vertical: 'bottom',
  wrap: false,
  numberFormat: 'General',
}
const csvReply = Type.Union([
  Type.Object({ rows: Type.Array(Type.Array(Type.String({ maxLength: 65536 }), { maxItems: previewLimits.cells }), { maxItems: previewLimits.cells }) }, { additionalProperties: false }),
  Type.Object({ error: Type.String({ maxLength: 256 }) }, { additionalProperties: false }),
])

/** Preserve BOM-marked UTF-16 and literal fields; the disposable worker bounds parser lifetime. */
export const parseDelimitedPreview = async (bytes: Buffer, delimiter: string, signal: AbortSignal): Promise<SpreadsheetPreview> => {
  let text: string
  try {
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
  } catch (cause) {
    throw new FilePreviewError('表格编码无效，请另存为 UTF-8 或带 BOM 的 UTF-16 后重试。', { cause })
  }
  signal.throwIfAborted()
  const rows = await new Promise<string[][]>((resolve, reject): void => {
    const worker = new Worker(new URL(`../../${workerResources.csvPreview.file}`, import.meta.url), { workerData: { text, delimiter } })
    const stop = (): void => {
      void worker.terminate()
    }
    const abort = (): void => {
      stop()
      reject(signal.reason)
    }
    const timer = setTimeout((): void => {
      stop()
      reject(new FilePreviewError('表格解析超时，可查看源码或用系统应用打开。'))
    }, 15000)
    signal.addEventListener('abort', abort, { once: true })
    worker.once('message', (value: unknown): void => {
      try {
        const reply = parseDto(csvReply, value)
        if ('error' in reply) reject(new FilePreviewError(reply.error))
        else resolve(reply.rows)
      } catch (error) {
        reject(new FilePreviewError('表格解析结果无效或字段过长，可查看源码或用系统应用打开。', { cause: error }))
      }
      stop()
    })
    worker.once('error', reject)
    worker.once('exit', (code): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      if (code !== 0) reject(new FilePreviewError('表格解析未完成，请重新加载。'))
    })
  })
  signal.throwIfAborted()
  const columns = rows.reduce((maximum, row): number => Math.max(maximum, row.length), 0)
  return {
    sheets: [
      {
        name: '数据',
        state: 'visible',
        rows: rows.map(() => ({ size: 24, hidden: false })),
        columns: Array.from({ length: columns }, () => ({ size: 120, hidden: false })),
        freeze: { rows: 0, columns: 0 },
        merges: [],
        cells: rows.flatMap((row, r) => row.map((value, column) => ({ row: r, column, value, text: value, cached: true, style: 0 }))),
      },
    ],
    styles: [defaultPreviewStyle],
    formulas: 0,
    missingResults: 0,
    notices: [],
  }
}
