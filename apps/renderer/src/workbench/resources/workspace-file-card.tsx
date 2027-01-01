import type { ConversationHistoryRequest, WorkspaceMutationResult, WorkspaceReadResult, WorkspaceSearchResult, WorkspaceToolResult } from '@workspace/shared/resources'
import { Button } from '@workspace/ui/components/button'
import { useContext, type ReactElement } from 'react'
import { HistoryRequestContext } from '../conversation/conversation-history-context.ts'
import { openResource } from './resource-state.ts'
import { HighlightedCodeBlock, PlainCodeBlock } from '../markdown/code-block-view.tsx'

type WorkspaceImageResult = Extract<WorkspaceToolResult, { image: unknown }>

const WorkspaceOperationCard = ({ result }: { result: WorkspaceMutationResult }): ReactElement => (
  <p className="text-sm break-all">
    {result.operation === 'create' ? '已创建' : result.operation === 'edit' ? `已编辑 · ${result.replacements} 处替换` : '已替换'} · {result.target.path}
  </p>
)

const WorkspaceLinesCard = ({ result }: { result: WorkspaceReadResult }): ReactElement => (
  <div className="flex min-w-0 flex-col gap-2 text-sm">
    <p className="break-all">
      {result.target.path} · 读取时共 {result.totalLines} 行
    </p>
    <HighlightedCodeBlock
      source={result.lines.length ? result.lines.map((line) => line.text).join('\n') : '（空文件）'}
      language=""
      highlight={false}
      lineNumbers={result.lines.length > 0}
      lineNumberStart={(result.lines[0]?.number ?? 1) - 1}
      copyable={false}
      wrapable={false}
      showHeader={false}
    />
    {result.next !== null || result.truncatedLines ? (
      <p className="text-muted-foreground">
        {result.truncatedLines ? '长行已截断。' : ''}
        {result.next !== null ? `继续读取：offset=${result.next}` : ''}
      </p>
    ) : null}
  </div>
)

const WorkspaceImageCard = ({ result }: { result: WorkspaceImageResult }): ReactElement => (
  <p className="text-sm break-all">
    {result.target.path} · {result.image.mediaType} · {result.image.width} × {result.image.height}
  </p>
)

const WorkspaceMatchesCard = ({ result, scope }: { result: WorkspaceSearchResult; scope: ConversationHistoryRequest | null }): ReactElement => (
  <div className="flex min-w-0 flex-col gap-2 text-sm">
    <PlainCodeBlock
      text={result.files.map((file) => file.path).join('\n') || result.matches.map((match) => `${match.path}:${match.line}: ${match.text}${match.truncated ? '…' : ''}`).join('\n') || '未找到匹配'}
    />
    <p className="text-muted-foreground">
      {result.incomplete ? '已搜索部分共' : '共'} {result.total} 个匹配{result.truncated ? ' · 仅展示部分结果' : ''}
      {result.incomplete ? ' · 搜索未完整完成' : ''}
      {result.skipped !== undefined ? ` · 跳过 ${result.skipped} 个文件` : ''}
    </p>
    {result.fullOutput ? (
      <div className="flex min-w-0 flex-col gap-1">
        {scope ? (
          <Button variant="outline" size="sm" className="self-start" onClick={(): void => openResource(scope, { kind: 'workspace-file', id: result.fullOutput!.target.id })}>
            {result.limit === 100 ? '查看全部路径' : '查看全部匹配'}
          </Button>
        ) : null}
        {result.limit !== 100 ? <p className="text-muted-foreground">包含全部匹配，长行仍可能截断；更多上下文请查看源文件</p> : null}
        <p className="text-muted-foreground break-all">{result.fullOutput.target.path}</p>
      </div>
    ) : null}
    {result.limits.map((limit) => (
      <p key={limit} className="text-muted-foreground">
        {limit}
      </p>
    ))}
  </div>
)

/** Historical tool facts stay distinct from the current file opened in the resource workspace. */
export const WorkspaceFileCard = ({ value }: { value: WorkspaceToolResult }): ReactElement => {
  const scope = useContext(HistoryRequestContext)
  if ('operation' in value) return <WorkspaceOperationCard result={value} />
  if ('lines' in value) return <WorkspaceLinesCard result={value} />
  if ('image' in value) return <WorkspaceImageCard result={value} />
  if ('matches' in value) return <WorkspaceMatchesCard result={value} scope={scope} />
  return <p className="text-sm break-all">工作目录 · {value.cwd}</p>
}
