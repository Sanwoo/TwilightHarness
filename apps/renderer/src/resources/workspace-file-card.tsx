import type { ReactElement } from 'react'
import { parseDto, WorkspaceToolResultSchema } from '@workspace/contracts'

/** Historical tool facts stay distinct from the current file opened in the resource workspace. */
export const WorkspaceFileCard = ({ value }: { value: unknown }): ReactElement => {
  const result = parseDto(WorkspaceToolResultSchema, value)
  if ('operation' in result)
    return (
      <p className="text-sm break-all">
        {result.operation === 'create' ? '已创建' : result.operation === 'edit' ? `已编辑 · ${result.replacements} 处替换` : '已替换'} · {result.target.path}
      </p>
    )
  if ('lines' in result)
    return (
      <div className="space-y-2 text-sm">
        <p className="break-all">
          {result.target.path} · 读取时共 {result.totalLines} 行
        </p>
        <pre className="break-words whitespace-pre-wrap">{result.lines.map((line) => `${line.number}: ${line.text}`).join('\n') || '（空文件）'}</pre>
        {result.next !== null || result.truncatedLines ? (
          <p className="text-muted-foreground">
            {result.truncatedLines ? '长行已截断。' : ''}
            {result.next !== null ? `继续读取：offset=${result.next}` : ''}
          </p>
        ) : null}
      </div>
    )
  if ('image' in result)
    return (
      <p className="text-sm break-all">
        {result.target.path} · {result.image.mediaType} · {result.image.width} × {result.image.height}
      </p>
    )
  if ('matches' in result)
    return (
      <div className="space-y-2 text-sm">
        <pre className="break-words whitespace-pre-wrap">
          {result.files.map((file) => file.path).join('\n') || result.matches.map((match) => `${match.path}:${match.line}: ${match.text}${match.truncated ? '…' : ''}`).join('\n') || '未找到匹配'}
        </pre>
        <p className="text-muted-foreground">
          已搜索部分共 {result.total} 个匹配{result.truncated ? ' · 结果已截断' : ''}
          {result.incomplete ? ' · 搜索未完整完成' : ''} · 跳过 {result.skipped} 个文件
        </p>
        {result.limits.map((limit) => (
          <p key={limit} className="text-muted-foreground">
            {limit}
          </p>
        ))}
      </div>
    )
  return <p className="text-sm break-all">工作目录 · {result.cwd}</p>
}
