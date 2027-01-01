/** Kind-specific renderers for authorized resource preview content. */

import { useState, type ReactElement } from 'react'
import { lazyContent } from '../../app/lazy-content.tsx'
import { type PreviewFormat, type Resource, type ResourceContent, type ResourceScope, previewLanguage } from '@workspace/shared/resources'
import { Button } from '@workspace/ui/components/button'
import { CodeBlock, CodeBlockContent } from '@workspace/ui/components/code-block'
import { Disclosure } from '@workspace/ui/composites/disclosure'
import { usePreviewWindowOpen, type ActiveHtmlPreview } from './preview-window.ts'
import { PreviewWindowButton, PreviewWindowStatus } from './preview-window.tsx'
import { copyCodeText } from '../markdown/code-copy.ts'
import { HighlightedCodeBlock } from '../markdown/code-block-view.tsx'
import { MarkdownFileContext } from '../markdown/markdown-file-context.ts'
import { SafeMarkdown } from '../markdown/safe-markdown.tsx'
import { PluginResource } from '../../plugins/plugin-runtime.tsx'
import { HtmlPreview } from './html-preview.tsx'
import { ResourcePreviewSkeleton } from './resource-preview-parts.tsx'
import { WorkspaceChangesView, WorkspaceDiffView } from './turn-workspace-changes.tsx'

const SpreadsheetFilePreview = lazyContent(async () => ({ default: (await import('./spreadsheet-preview.tsx')).SpreadsheetFilePreview }), '表格', {
  fallback: <ResourcePreviewSkeleton label="正在渲染文档…" />,
})

interface LoadedResourceProps {
  scope: ResourceScope
  resource: Resource
  sourcePath?: string | undefined
  content: ResourceContent
  offsets: number[]
  setOffsets: (offsets: number[]) => void
  selectFormat: (format: PreviewFormat) => void
  retainedHtmlActive: ActiveHtmlPreview | null
  onHtmlActiveChange: (entry: ActiveHtmlPreview | null) => void
}

const emptyFilePlaceholder = '（空文件）'

const EmptyFileBlock = (): ReactElement => (
  <CodeBlock>
    <CodeBlockContent wrap>{emptyFilePlaceholder}</CodeBlockContent>
  </CodeBlock>
)

const WorkspaceFileContent = ({
  scope,
  sourcePath,
  content,
  offsets,
  setOffsets,
}: {
  scope: ResourceScope
  sourcePath?: string | undefined
  content: Extract<ResourceContent, { kind: 'workspace-file' }>
  offsets: number[]
  setOffsets: (offsets: number[]) => void
}): ReactElement => {
  const hasLines = content.lines.length > 0
  const text = hasLines ? content.lines.map((line) => line.text).join('\n') : ''
  return (
    <>
      {!sourcePath ? <p className="text-muted-foreground text-xs">{content.target.path} · 本机当前文件</p> : null}
      <MarkdownFileContext.Provider value={{ scope, path: content.target.path }}>
        {!hasLines ? (
          <EmptyFileBlock />
        ) : content.format === 'markdown' ? (
          <SafeMarkdown text={text} />
        ) : content.format === 'code' ? (
          <HighlightedCodeBlock source={text} language={previewLanguage(content.name)} onCopy={copyCodeText} />
        ) : (
          <HighlightedCodeBlock source={text} language="" highlight={false} copyable={false} lineNumbers lineNumberStart={(content.lines[0]?.number ?? 1) - 1} />
        )}
      </MarkdownFileContext.Provider>
      <p className="text-muted-foreground text-xs">
        共 {content.totalLines} 行{content.truncatedByBytes ? ' · 输出达到字节上限' : ''}
        {content.truncatedLines ? ' · 长行已截断' : ''}
      </p>
      <FilePagination offsets={offsets} next={content.next} onChange={setOffsets} />
    </>
  )
}

const FileChangeContent = ({ content }: { content: Extract<ResourceContent, { kind: 'file-change' }> }): ReactElement => (
  <>
    <p className="text-muted-foreground text-xs">
      {content.path} · {content.operation === 'create' ? '创建' : content.operation === 'edit' ? '编辑' : '替换'}回执 · 工具执行时的内容
    </p>
    <p className="text-sm font-medium">修改前</p>
    <CodeBlock>
      <CodeBlockContent wrap>{!content.beforeText ? '（二进制原内容已保存）' : content.before === null ? '（文件不存在）' : content.before || emptyFilePlaceholder}</CodeBlockContent>
    </CodeBlock>
    <p className="text-sm font-medium">修改后</p>
    <CodeBlock>
      <CodeBlockContent wrap>{content.after || emptyFilePlaceholder}</CodeBlockContent>
    </CodeBlock>
    {content.truncated ? <p className="text-muted-foreground text-xs">回执预览已截断。</p> : null}
  </>
)

const FileContent = ({ content, offsets, setOffsets }: { content: Extract<ResourceContent, { kind: 'file' }>; offsets: number[]; setOffsets: (offsets: number[]) => void }): ReactElement => (
  <>
    <p className="text-muted-foreground text-xs">
      {content.name} · 已授权的本机导入快照 · 字符 {content.offset + 1}–{content.offset + content.text.length} / {content.total}
    </p>
    {!content.text && content.total === 0 ? (
      <EmptyFileBlock />
    ) : /\.(md|markdown)$/iu.test(content.name) ? (
      <SafeMarkdown text={content.text} />
    ) : (
      <HighlightedCodeBlock source={content.text} language={previewLanguage(content.name)} onCopy={copyCodeText} />
    )}
    <FilePagination offsets={offsets} next={content.next} onChange={setOffsets} />
  </>
)

/** PDF documents are untrusted bytes; main opens them in a sandboxed window without preload or bridge. */
const PdfPreview = ({ content }: { content: Extract<ResourceContent, { kind: 'pdf' }> }): ReactElement => {
  const { busy, message, open } = usePreviewWindowOpen(content.url, 'PDF 预览未打开：请重新加载已授权的文档后重试。')
  return (
    <>
      {content.missingFonts.length ? (
        <Disclosure className="text-sm" summary={`缺少 ${content.missingFonts.length} 种字体，排版可能变化`}>
          <ul>
            {content.missingFonts.map((font): ReactElement => (
              <li key={font}>{font}</li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <PreviewWindowButton busy={busy} onOpen={(): void => void open()} />
        <PreviewWindowStatus>{message || 'PDF 不在主工作台内嵌渲染；预览将在没有 preload 与 window.harness 桥的独立沙箱窗口中打开。'}</PreviewWindowStatus>
      </div>
    </>
  )
}

const FilePagination = ({ offsets, next, onChange }: { offsets: number[]; next: number | null; onChange: (offsets: number[]) => void }): ReactElement => (
  <div className="flex flex-wrap items-center gap-2">
    <Button variant="outline" disabled={offsets.length === 1} onClick={(): void => onChange(offsets.slice(0, -1))}>
      上一段
    </Button>
    <Button
      variant="outline"
      disabled={next === null}
      onClick={(): void => {
        if (next !== null) onChange([...offsets, next])
      }}
    >
      下一段
    </Button>
  </div>
)

/** SVG stays in an image context, where document scripts and external resource loads are disabled. */
const PreviewImage = ({ content }: { content: Extract<ResourceContent, { kind: 'image' }> }): ReactElement => {
  const [failed, setFailed] = useState(false)
  return failed ? (
    <p role="alert">图片无法解码，请用系统应用检查文件。</p>
  ) : (
    <img className="max-h-[70vh] max-w-full object-contain" src={`data:${content.mediaType};base64,${content.data}`} alt={content.name} onError={(): void => setFailed(true)} />
  )
}

/** Only the current authorized response reaches the kind-specific renderers. */
export const LoadedResource = ({ scope, resource, sourcePath, content, offsets, setOffsets, selectFormat, retainedHtmlActive, onHtmlActiveChange }: LoadedResourceProps): ReactElement => {
  switch (content.kind) {
    case 'image':
      return <PreviewImage content={content} />
    case 'html':
      return (
        <HtmlPreview
          key={content.version}
          scope={scope}
          resource={resource}
          content={content}
          onSource={(): void => selectFormat('code')}
          retainedActive={retainedHtmlActive}
          onActiveChange={onHtmlActiveChange}
        />
      )
    case 'spreadsheet':
      return <SpreadsheetFilePreview workbook={content.workbook} />
    case 'pdf':
      return <PdfPreview key={content.url} content={content} />
    case 'unsupported':
      return (
        <p role="status">
          {content.fileType} · {content.bytes.toLocaleString()} 字节。此格式暂不支持只读预览，请用系统应用打开。
        </p>
      )
    case 'plugin':
      return <PluginResource pluginId={content.pluginId} id={content.id} value={content.value} />
    case 'turn-changes':
      return <WorkspaceChangesView scope={scope} summary={content.summary} />
    case 'turn-diff':
      return <WorkspaceDiffView comparison={content.comparison} />
    case 'turn-changes-unavailable':
      return (
        <p role="status" className="text-sm">
          {content.reason}
        </p>
      )
    case 'workspace-file':
      return <WorkspaceFileContent scope={scope} sourcePath={sourcePath} content={content} offsets={offsets} setOffsets={setOffsets} />
    case 'file-change':
      return <FileChangeContent content={content} />
    case 'file':
      return <FileContent content={content} offsets={offsets} setOffsets={setOffsets} />
  }
}
