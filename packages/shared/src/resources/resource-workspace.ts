import { Type, type Static } from 'typebox'
import { ScopeInput, LocalId, LocalName } from '../common/local.js'
import { ResourceSchema, ResourceLayoutSchema } from './resource-layout.js'
import { WorkspaceChangesSummarySchema, WorkspaceFileDiffSchema } from './workspace-changes.js'
import { JsonValueSchema } from '../common/tools.js'
import { WorkspaceReadResultSchema } from './workspace-files.js'
import { PresentedFileSchema } from './presented-files.js'
import { ChildAddressSchema } from '../tasks/delegation.js'
import { PreviewFormatSchema, SpreadsheetPreviewSchema, HtmlPreviewAssetSchema, PreviewLocationSchema, previewLimits } from './file-preview.js'

const exact = { additionalProperties: false }
export const ResourceScopeSchema = Type.Object({ ...ScopeInput.properties, projectId: LocalId, conversationId: LocalId, taskId: LocalId }, exact)
export type ResourceScope = Static<typeof ResourceScopeSchema>
export const OpenWebLinkInput = Type.Object({ ...ResourceScopeSchema.properties, url: Type.String({ minLength: 1, maxLength: 4096 }) }, exact)
export const OpenWebLinkResult = Type.Object({ opened: Type.Literal(true) }, exact)
export const ResourceListSchema = Type.Array(
  Type.Object({ resource: ResourceSchema, title: LocalName, presented: Type.Optional(Type.Object({ ...PresentedFileSchema.properties, turnId: LocalId }, exact)) }, exact),
  { maxItems: 1000 },
)
export type ResourceList = Static<typeof ResourceListSchema>
export const PresentedFilesInput = Type.Object(
  { ...ResourceScopeSchema.properties, taskVersion: Type.Optional(Type.Integer({ minimum: 1 })), child: Type.Optional(ChildAddressSchema), turnId: Type.Optional(LocalId) },
  exact,
)
export const ResourceReadInput = Type.Object(
  {
    ...ResourceScopeSchema.properties,
    resource: ResourceSchema,
    offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 10000000 })),
    requestId: Type.Optional(LocalId),
    format: Type.Optional(PreviewFormatSchema),
  },
  exact,
)
export type ResourceReadRequest = Static<typeof ResourceReadInput>
export const ResourceCancelInput = Type.Object({ ...ResourceScopeSchema.properties, requestId: LocalId }, exact)
export const ResourceCancelResult = Type.Object({ cancelled: Type.Boolean() }, exact)
export const OpenSourceFileInput = Type.Object({ ...ResourceScopeSchema.properties, resource: ResourceSchema }, exact)
export const PrepareHtmlPreviewInput = Type.Object(
  {
    ...ResourceScopeSchema.properties,
    resource: ResourceSchema,
    requestId: LocalId,
    version: Type.String({ minLength: 1, maxLength: 256 }),
    interactive: Type.Boolean(),
    assets: Type.Array(HtmlPreviewAssetSchema, { maxItems: previewLimits.assets }),
  },
  exact,
)
export const ResourceContentSchema = Type.Union([
  Type.Object({ kind: Type.Literal('turn-changes-unavailable'), reason: Type.String({ maxLength: 2000 }) }, exact),
  Type.Object({ kind: Type.Literal('turn-changes'), summary: WorkspaceChangesSummarySchema }, exact),
  Type.Object({ kind: Type.Literal('turn-diff'), comparison: WorkspaceFileDiffSchema }, exact),
  Type.Object({ kind: Type.Literal('workspace-file'), name: LocalName, ...WorkspaceReadResultSchema.properties, format: Type.Optional(PreviewFormatSchema) }, exact),
  Type.Object({ kind: Type.Literal('html'), name: LocalName, path: Type.String(), version: Type.String(), source: Type.String({ maxLength: previewLimits.fileBytes }) }, exact),
  Type.Object(
    {
      kind: Type.Literal('pdf'),
      name: LocalName,
      path: Type.String(),
      version: Type.String(),
      ...PreviewLocationSchema.properties,
      missingFonts: Type.Array(Type.String({ maxLength: 256 }), { maxItems: 1000 }),
    },
    exact,
  ),
  Type.Object({ kind: Type.Literal('spreadsheet'), name: LocalName, path: Type.String(), version: Type.String(), workbook: SpreadsheetPreviewSchema }, exact),
  Type.Object({ kind: Type.Literal('unsupported'), name: LocalName, path: Type.String(), fileType: Type.String({ maxLength: 256 }), bytes: Type.Integer({ minimum: 0 }) }, exact),
  Type.Object(
    {
      kind: Type.Literal('file-change'),
      name: LocalName,
      path: Type.String(),
      operation: Type.Enum(['create', 'update', 'edit']),
      beforeVersion: Type.Union([Type.String(), Type.Null()]),
      version: Type.String(),
      before: Type.Union([Type.String({ maxLength: 16000 }), Type.Null()]),
      beforeText: Type.Boolean(),
      after: Type.String({ maxLength: 16000 }),
      truncated: Type.Boolean(),
    },
    exact,
  ),
  Type.Object({ kind: Type.Literal('plugin'), pluginId: LocalId, id: LocalId, value: JsonValueSchema }, exact),
  Type.Object(
    {
      kind: Type.Literal('image'),
      name: LocalName,
      mediaType: Type.Enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml']),
      data: Type.String({ maxLength: Math.ceil(previewLimits.fileBytes / 3) * 4 }),
    },
    exact,
  ),
  Type.Object(
    {
      kind: Type.Literal('file'),
      name: LocalName,
      text: Type.String({ maxLength: 16000 }),
      offset: Type.Integer({ minimum: 0 }),
      total: Type.Integer({ minimum: 0 }),
      next: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
    },
    exact,
  ),
])
export type ResourceContent = Static<typeof ResourceContentSchema>
export const ResourceLayoutViewSchema = Type.Object({ layout: Type.Union([ResourceLayoutSchema, Type.Null()]), repaired: Type.Boolean() }, exact)
export const SaveResourceLayoutInput = Type.Object({ ...ResourceScopeSchema.properties, layout: ResourceLayoutSchema }, exact)
export const resourceChannels = {
  list: 'resources:list',
  presented: 'resources:presented',
  read: 'resources:read',
  html: 'resources:prepare-html',
  cancel: 'resources:cancel',
  openSource: 'resources:open-source',
  load: 'resources:load-layout',
  save: 'resources:save-layout',
  openWeb: 'resources:open-web',
} as const
export interface ResourceBridge {
  prepareHtmlPreview: (input: Static<typeof PrepareHtmlPreviewInput>) => Promise<Static<typeof PreviewLocationSchema>>
  listPresentedFiles: (input: Static<typeof PresentedFilesInput>) => Promise<ResourceList>
  openSourceFile: (input: Static<typeof OpenSourceFileInput>) => Promise<Static<typeof OpenWebLinkResult>>
  cancelResourceRead: (input: Static<typeof ResourceCancelInput>) => Promise<Static<typeof ResourceCancelResult>>
  openWebLink: (input: Static<typeof OpenWebLinkInput>) => Promise<Static<typeof OpenWebLinkResult>>
  listResources: (input: ResourceScope) => Promise<ResourceList>
  readResource: (input: ResourceReadRequest) => Promise<ResourceContent>
  loadResourceLayout: (input: ResourceScope) => Promise<Static<typeof ResourceLayoutViewSchema>>
  saveResourceLayout: (input: Static<typeof SaveResourceLayoutInput>) => Promise<Static<typeof ResourceLayoutViewSchema>>
}
