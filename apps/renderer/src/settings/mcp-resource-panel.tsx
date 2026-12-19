import type { McpResourceRequest } from '@workspace/shared/capabilities'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import type { ReactElement } from 'react'

/** Read-only shared-resource browser for one selected MCP server. */
export const McpResourcePanel = ({
  editing,
  reading,
  uri,
  result,
  error,
  onUriChange,
  onRead,
  onCancel,
}: {
  editing: string
  reading: boolean
  uri: string
  result?: string
  error?: string
  onUriChange: (uri: string) => void
  onRead: (method: McpResourceRequest['method']) => void
  onCancel: () => void
}): ReactElement => (
  <div className="grid gap-3 border-t pt-4">
    <h3 className="font-medium">共享资源 · {editing}</h3>
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" disabled={reading} onClick={() => onRead('resources/list')}>
        发现资源
      </Button>
      <Button variant="outline" disabled={reading} onClick={() => onRead('resources/templates/list')}>
        资源模板
      </Button>
    </div>
    <Field>
      <FieldLabel htmlFor="mcp-uri">资源 URI</FieldLabel>
      <Input id="mcp-uri" value={uri} onChange={(event) => onUriChange(event.target.value)} />
    </Field>
    <div className="flex gap-2">
      <Button disabled={reading || !uri} onClick={() => onRead('resources/read')}>
        读取资源
      </Button>
      {reading ? (
        <Button variant="outline" onClick={onCancel}>
          取消读取
        </Button>
      ) : null}
    </div>
    {result ? (
      <pre aria-label="MCP 资源结果" className="bg-muted max-h-80 overflow-auto rounded-md p-3 text-xs break-all whitespace-pre-wrap">
        {result}
      </pre>
    ) : null}
    {error ? (
      <Alert variant="destructive">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    ) : null}
  </div>
)
