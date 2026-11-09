import {
  resourceChannels,
  ResourceScopeSchema,
  ResourceReadInput,
  SaveResourceLayoutInput,
  ResourceListSchema,
  ResourceContentSchema,
  ResourceLayoutViewSchema,
  OpenWebLinkInput,
  OpenWebLinkResult,
  PresentedFilesInput,
  OpenSourceFileInput,
  ResourceCancelInput,
  ResourceCancelResult,
  PrepareHtmlPreviewInput,
  PreviewLocationSchema,
  type ResourceBridge,
} from '@workspace/shared'
import { validatedInvoke } from '../ipc/preload-invoke.ts'

/** Expose resource identity operations only; no arbitrary path, storage key or process capability. */
export const resourceBridge: ResourceBridge = {
  prepareHtmlPreview: validatedInvoke(resourceChannels.html, PrepareHtmlPreviewInput, PreviewLocationSchema),
  listPresentedFiles: validatedInvoke(resourceChannels.presented, PresentedFilesInput, ResourceListSchema),
  openSourceFile: validatedInvoke(resourceChannels.openSource, OpenSourceFileInput, OpenWebLinkResult),
  cancelResourceRead: validatedInvoke(resourceChannels.cancel, ResourceCancelInput, ResourceCancelResult),
  openWebLink: validatedInvoke(resourceChannels.openWeb, OpenWebLinkInput, OpenWebLinkResult),
  listResources: validatedInvoke(resourceChannels.list, ResourceScopeSchema, ResourceListSchema),
  readResource: validatedInvoke(resourceChannels.read, ResourceReadInput, ResourceContentSchema),
  loadResourceLayout: validatedInvoke(resourceChannels.load, ResourceScopeSchema, ResourceLayoutViewSchema),
  saveResourceLayout: validatedInvoke(resourceChannels.save, SaveResourceLayoutInput, ResourceLayoutViewSchema),
}
