import type { BrowserObservation } from '@workspace/shared/capabilities'
import type { ReactElement } from 'react'
import { PlainCodeBlock } from '../markdown/code-block-view.tsx'

/** Result cards load with the plugin without loading the interactive browser resource. */
export const BrowserResultCard = ({ value }: { value: BrowserObservation }): ReactElement => {
  const result = value
  return (
    <article className="flex flex-col gap-2">
      <p className="font-medium">{result.status === 'human_required' ? '浏览器等待本机接管' : '浏览器观察'}</p>
      {result.text ? <PlainCodeBlock text={result.text} className="max-h-80 overflow-y-auto" /> : null}
      {result.downloads.map((file) => (
        <p key={file.id} className="text-sm break-all">
          {file.name} · {file.bytes} 字节 · {file.path}
        </p>
      ))}
    </article>
  )
}
