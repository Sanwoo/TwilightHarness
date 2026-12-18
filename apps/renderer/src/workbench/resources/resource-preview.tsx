import { lazyContent } from '../../app/content-boundary.tsx'
import type { PreviewFormat, Resource, ResourceContent, ResourceScope } from '@workspace/shared'
import { filePreviewFormats, previewLanguage, resourceKey } from '@workspace/shared/resources'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { MarkdownCode } from '../markdown/markdown-code.tsx'
import { MarkdownFileContext } from '../markdown/markdown-file-context.ts'
import { SafeMarkdown } from '../markdown/safe-markdown.tsx'
import { PluginResource } from '../../plugins/plugin-runtime.tsx'
import { HtmlPreview } from './html-preview.tsx'
import { cancelHtmlPreview, usePreviewWindowOpen, type ActiveHtmlPreview } from './preview-window.ts'
import { PreviewWindowButton, PreviewWindowStatus } from './preview-window.tsx'
import { PresentedFileActions } from './presented-files.tsx'
import { useResourceAccess } from './resource-catalog.ts'
import { startResourceRead } from './resource-read.ts'
import { resourceFailureMessage, resourceViewKey, useResourceState, useRetainedResource } from './resource-state.ts'
import { WorkspaceChangesView, WorkspaceDiffView } from './turn-workspace-changes.tsx'

const SpreadsheetFilePreview = lazyContent(async () => ({ default: (await import('./spreadsheet-preview.tsx')).SpreadsheetFilePreview }), '表格', { fallback: <p role="status">正在渲染文档…</p> })
const formatNames: Record<PreviewFormat, string> = { auto: '自动', markdown: 'Markdown', code: '代码 / 源码', text: '纯文本', html: 'HTML', spreadsheet: '电子表格' }

type PreviewResult = { query: string; content: ResourceContent } | { query: string; error: string }

/** Read bounded files; stale replies cannot repopulate revoked resource views. */
export const ResourcePreview = ({ scope, resource, sourcePath, visible }: { scope: ResourceScope; resource: Resource; sourcePath?: string; visible: boolean }): ReactElement => {
  const [{ offsets, format }, retain] = useRetainedResource(scope, resource, (view) => ({ offsets: view.offsets, format: view.format }))
  const body = useRef<HTMLDivElement>(null)
  const formatId = useId()
  const access = useResourceAccess(scope.projectId)
  const [htmlActive, setHtmlActive] = useState<ActiveHtmlPreview | null>(null)
  const htmlActiveRef = useRef<ActiveHtmlPreview | null>(null)
  const retainHtmlActive = useCallback((entry: ActiveHtmlPreview | null): void => {
    htmlActiveRef.current = entry
    setHtmlActive(entry)
  }, [])
  const previewWindowLifecycle = JSON.stringify([scope, resourceKey(resource), access])
  useEffect(() => {
    setHtmlActive(null) // eslint-disable-line react-hooks/set-state-in-effect
    return (): void => {
      const entry = htmlActiveRef.current
      htmlActiveRef.current = null
      if (entry) cancelHtmlPreview(entry)
    }
  }, [previewWindowLifecycle])
  const [result, setResult] = useState<PreviewResult | null>(null)
  const [retry, setRetry] = useState(0)
  const setOffsets = (offsets: number[]): void => retain({ offsets })
  const setFormat = (format: PreviewFormat): void => retain({ format })
  const cancel = useRef<(() => void) | null>(null)
  const offset = offsets.at(-1) ?? 0
  const query = JSON.stringify([scope, resourceKey(resource), access, retry, offset, format])
  const current = result?.query === query ? result : null
  const content = current && 'content' in current ? current.content : null
  const valid = !!content && (content.kind !== 'pdf' || visible)
  const error = current && 'error' in current ? current.error : ''
  const busy = !valid && !error
  useEffect((): (() => void) => {
    const stop = startResourceRead(scope, {
      lifetime: 'preview',
      read: (input) => window.harness!.readResource({ ...input, resource, offset, format }),
      onSuccess: (content) => setResult({ query, content }),
      onError: (error) => setResult({ query, error: resourceFailureMessage(error) }),
    })
    cancel.current = stop
    return (): void => {
      stop()
      cancel.current = null
    }
  }, [scope, resource, offset, query, format])
  useLayoutEffect(() => {
    const container = body.current?.closest<HTMLElement>('.resource-body')
    if (visible && valid && container) container.scrollTop = useResourceState.getState().views[resourceViewKey(scope, resource)]?.scroll ?? 0
  }, [visible, valid]) // eslint-disable-line react-hooks/exhaustive-deps
  const pathResource = resource.kind === 'presented-file' || resource.kind === 'workspace-file'
  const path = sourcePath ?? (pathResource && valid && content && 'path' in content ? content.path : valid && content?.kind === 'workspace-file' ? content.target.path : undefined)
  const formats = content?.kind === 'unsupported' || content?.kind === 'image' ? ['auto' as const] : filePreviewFormats(path ?? (content && 'name' in content ? content.name : ''))
  const selectFormat = (next: PreviewFormat): void => {
    setOffsets([0])
    setFormat(next)
  }
  return (
    <div ref={body} className="flex min-w-0 flex-col gap-3">
      {path ? (
        <div className="grid gap-2">
          <p className="resource-path">{path}</p>
          <PresentedFileActions scope={scope} resource={resource} path={path} />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {pathResource ? (
          <Field orientation="horizontal" className="w-auto">
            <FieldLabel htmlFor={formatId}>格式</FieldLabel>
            <Select value={format} onValueChange={(value): void => selectFormat(value as PreviewFormat)}>
              <SelectTrigger id={formatId} aria-label="预览格式" className="w-auto">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="auto">自动</SelectItem>
                  {formats
                    .filter((item) => item !== 'auto')
                    .map((item): ReactElement => (
                      <SelectItem key={item} value={item}>
                        {formatNames[item]}
                      </SelectItem>
                    ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          onClick={(): void => {
            setOffsets([0])
            setRetry(retry + 1)
          }}
        >
          重新加载
        </Button>
        {busy ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={(): void => {
              cancel.current?.()
              setResult({ query, error: '预览已取消，可重新加载。' })
            }}
          >
            取消预览
          </Button>
        ) : null}
      </div>
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : !valid ? (
        <p role="status">正在渲染文档…</p>
      ) : null}
      {valid && content ? (
        <LoadedResource
          scope={scope}
          resource={resource}
          sourcePath={sourcePath}
          content={content}
          offsets={offsets}
          setOffsets={setOffsets}
          selectFormat={selectFormat}
          retainedHtmlActive={htmlActive}
          onHtmlActiveChange={retainHtmlActive}
        />
      ) : null}
    </div>
  )
}

/** Only the current authorized response reaches the kind-specific renderers. */
const LoadedResource = ({
  scope,
  resource,
  sourcePath,
  content,
  offsets,
  setOffsets,
  selectFormat,
  retainedHtmlActive,
  onHtmlActiveChange,
}: {
  scope: ResourceScope
  resource: Resource
  sourcePath?: string
  content: ResourceContent
  offsets: number[]
  setOffsets: (offsets: number[]) => void
  selectFormat: (format: PreviewFormat) => void
  retainedHtmlActive: ActiveHtmlPreview | null
  onHtmlActiveChange: (entry: ActiveHtmlPreview | null) => void
}): ReactElement => {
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
    case 'workspace-file': {
      const text = content.lines.map((line) => line.text).join('\n')
      return (
        <>
          {!sourcePath ? <p className="text-muted-foreground text-xs">{content.target.path} · 本机当前文件</p> : null}
          <MarkdownFileContext.Provider value={{ scope, path: content.target.path }}>
            {content.format === 'markdown' ? (
              <SafeMarkdown text={text} />
            ) : content.format === 'code' ? (
              <MarkdownCode source={text} language={previewLanguage(content.name)} />
            ) : (
              <pre className="text-sm break-words whitespace-pre-wrap">{content.lines.map((line) => `${line.number}: ${line.text}`).join('\n') || '（空文件）'}</pre>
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
    case 'file-change':
      return (
        <>
          <p className="text-muted-foreground text-xs">
            {content.path} · {content.operation === 'create' ? '创建' : content.operation === 'edit' ? '编辑' : '替换'}回执 · 工具执行时的内容
          </p>
          <p className="text-sm font-medium">修改前</p>
          <pre className="text-sm break-words whitespace-pre-wrap">{!content.beforeText ? '（二进制原内容已保存）' : content.before === null ? '（文件不存在）' : content.before || '（空文件）'}</pre>
          <p className="text-sm font-medium">修改后</p>
          <pre className="text-sm break-words whitespace-pre-wrap">{content.after || '（空文件）'}</pre>
          {content.truncated ? <p className="text-muted-foreground text-xs">回执预览已截断。</p> : null}
        </>
      )
    case 'file':
      return (
        <>
          <p className="text-muted-foreground text-xs">
            {content.name} · 已授权的本机导入快照 · 字符 {content.offset + 1}–{content.offset + content.text.length} / {content.total}
          </p>
          {/\.(md|markdown)$/iu.test(content.name) ? <SafeMarkdown text={content.text} /> : <MarkdownCode source={content.text} language={previewLanguage(content.name)} />}
          <FilePagination offsets={offsets} next={content.next} onChange={setOffsets} />
        </>
      )
  }
}

/** PDF documents are untrusted bytes; main opens them in a sandboxed window without preload or bridge. */
const PdfPreview = ({ content }: { content: Extract<ResourceContent, { kind: 'pdf' }> }): ReactElement => {
  const { busy, message, open } = usePreviewWindowOpen(content.url, 'PDF 预览未打开：请重新加载已授权的文档后重试。')
  return (
    <>
      {content.missingFonts.length ? (
        <details className="text-sm">
          <summary>缺少 {content.missingFonts.length} 种字体，排版可能变化</summary>
          <ul>
            {content.missingFonts.map((font): ReactElement => (
              <li key={font}>{font}</li>
            ))}
          </ul>
        </details>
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
