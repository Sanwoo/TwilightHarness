import { parentPort, workerData } from 'node:worker_threads'
import Papa from 'papaparse'
import { previewLimits } from '@workspace/shared/resources'

const input = workerData as { text: string; delimiter: string }
const rows: string[][] = []
let columns = 0
Papa.parse<string[]>(input.text, {
  delimiter: input.delimiter,
  dynamicTyping: false,
  skipEmptyLines: false,
  step: (result, parser): void => {
    columns = Math.max(columns, result.data.length)
    if (result.errors.length || columns > 16384 || (rows.length + 1) * columns > previewLimits.cells) {
      parentPort!.postMessage({ error: result.errors.length ? 'CSV/TSV 引号或字段格式无效，请查看源码修正后重试。' : '表格超过 16384 列或 250000 个单元格的只读预览上限。' })
      parser.abort()
      return
    }
    rows.push(result.data)
  },
  complete: (result): void => {
    if (!result.meta.aborted) parentPort!.postMessage({ rows })
  },
})
