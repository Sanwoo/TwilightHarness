import type { ForgeFile } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import type { ReactElement } from 'react'

/** Render one remote PR file without owning selection or request state. */
export const ForgeFileView = ({ file, busy, read }: { file: ForgeFile; busy: boolean; read: (side: 'base' | 'head') => void }): ReactElement => (
  <div className="grid min-w-0 gap-2">
    <p className="break-all">
      {file.previousPath ? `${file.previousPath} → ` : ''}
      {file.path} · {file.status}
    </p>
    {file.patchLimited ? <p role="status">{file.patch === null ? '无文本补丁：可能为二进制、空文件或内容受限。可读取固定提交确认。' : 'GitHub 返回的补丁不完整；可读取固定提交文件。'}</p> : null}
    {file.patch !== null ? (
      <pre aria-label="文件补丁" className="bg-muted max-h-96 overflow-auto rounded-md p-3 text-xs">
        {file.patch.split('\n').map((line, index) => (
          <span key={index} className={`block ${line.startsWith('+') ? 'bg-accent text-accent-foreground' : line.startsWith('-') ? 'text-destructive' : ''}`}>
            {line || ' '}
          </span>
        ))}
      </pre>
    ) : null}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" disabled={busy || file.status === 'added'} onClick={() => read('base')}>
        读取 Base 文件
      </Button>
      <Button size="sm" variant="outline" disabled={busy || file.status === 'removed'} onClick={() => read('head')}>
        读取 Head 文件
      </Button>
    </div>
  </div>
)
