import { Type, type Static } from 'typebox'
import type { IpcMethod, IpcMethodsBridge } from '../common/ipc-contract.js'
import { LocalId, LocalName } from '../common/identity.js'
import { ScopeInput } from '../common/ipc-contract.js'
import { JsonValueSchema } from '../common/json.js'
import { ChildAddressSchema } from '../tasks/delegation.js'
import { HtmlPreviewAssetSchema, PreviewFormatSchema, PreviewLocationSchema, SpreadsheetPreviewSchema, previewLimits } from './file-preview.js'
import { PresentedFileSchema } from './presented-files.js'
import { ResourceLayoutSchema, ResourceSchema } from './resource-layout.js'
import { WorkspaceChangesSummarySchema, WorkspaceFileDiffSchema } from './workspace-changes.js'
import { WorkspaceReadResultSchema } from './workspace-files.js'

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
export const presentedTurnBatchSize = 32
export const PresentedTurnsInput = Type.Object(
  {
    ...ResourceScopeSchema.properties,
    taskVersion: Type.Optional(Type.Integer({ minimum: 1 })),
    child: Type.Optional(ChildAddressSchema),
    turnIds: Type.Array(LocalId, { minItems: 1, maxItems: presentedTurnBatchSize, uniqueItems: true }),
  },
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
  presentedTurns: 'resources:presented-turns',
  read: 'resources:read',
  html: 'resources:prepare-html',
  openPreview: 'resources:open-preview',
  cancel: 'resources:cancel',
  openSource: 'resources:open-source',
  load: 'resources:load-layout',
  save: 'resources:save-layout',
  openWeb: 'resources:open-web',
} as const
export type ResourceBridge = IpcMethodsBridge<typeof resourceMethods>

export const resourceMethods = {
  prepareHtmlPreview: { channel: resourceChannels.html, input: PrepareHtmlPreviewInput, output: PreviewLocationSchema },
  openPreviewWindow: { channel: resourceChannels.openPreview, input: PreviewLocationSchema, output: OpenWebLinkResult },
  listPresentedTurns: {
    channel: resourceChannels.presentedTurns,
    input: PresentedTurnsInput,
    output: Type.Array(Type.Object({ turnId: LocalId, files: ResourceListSchema }, exact), { maxItems: presentedTurnBatchSize }),
  },
  openSourceFile: { channel: resourceChannels.openSource, input: OpenSourceFileInput, output: OpenWebLinkResult },
  cancelResourceRead: { channel: resourceChannels.cancel, input: ResourceCancelInput, output: ResourceCancelResult },
  openWebLink: { channel: resourceChannels.openWeb, input: OpenWebLinkInput, output: OpenWebLinkResult },
  listResources: { channel: resourceChannels.list, input: ResourceScopeSchema, output: ResourceListSchema },
  readResource: { channel: resourceChannels.read, input: ResourceReadInput, output: ResourceContentSchema },
  loadResourceLayout: { channel: resourceChannels.load, input: ResourceScopeSchema, output: ResourceLayoutViewSchema },
  saveResourceLayout: { channel: resourceChannels.save, input: SaveResourceLayoutInput, output: ResourceLayoutViewSchema },
} as const satisfies Record<string, IpcMethod>
