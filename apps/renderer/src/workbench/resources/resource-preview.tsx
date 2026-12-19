/** Read bounded files and present the current authorized resource preview. */

import type { ReactElement } from 'react'
import type { Resource, ResourceScope } from '@workspace/shared/resources'
import { PresentedFileActions } from './presented-files.tsx'
import { LoadedResource } from './resource-preview-content.tsx'
import { ResourcePreviewStatus, ResourcePreviewToolbar } from './resource-preview-parts.tsx'
import { useResourcePreviewController } from './resource-preview-state.ts'

/** Read bounded files; stale replies cannot repopulate revoked resource views. */
export const ResourcePreview = ({ scope, resource, sourcePath, visible }: { scope: ResourceScope; resource: Resource; sourcePath?: string | undefined; visible: boolean }): ReactElement => {
  const controller = useResourcePreviewController({ scope, resource, sourcePath, visible })
  const { body, path, valid, content, offsets, setOffsets, selectFormat, htmlActive, retainHtmlActive, error } = controller
  return (
    <div ref={body} className="flex min-w-0 flex-col gap-3">
      {path ? (
        <div className="grid gap-2">
          <p className="resource-path">{path}</p>
          <PresentedFileActions scope={scope} resource={resource} path={path} />
        </div>
      ) : null}
      <ResourcePreviewToolbar controller={controller} />
      <ResourcePreviewStatus error={error} valid={valid} />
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
