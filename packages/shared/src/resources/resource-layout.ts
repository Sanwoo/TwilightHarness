import { Type, type Static } from 'typebox'

import { LocalId } from '../common/identity.js'

const exact = { additionalProperties: false }
const version = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
/** Only implemented resource kinds are admitted; identity contains no path, body or executable options. */
export const ResourceSchema = Type.Union([
  Type.Object({ kind: Type.Literal('native'), id: Type.Literal('applications') }, exact),
  Type.Object({ kind: Type.Literal('browser'), id: LocalId }, exact),
  Type.Object({ kind: Type.Literal('forge'), id: Type.Literal('pr') }, exact),
  Type.Object({ kind: Type.Literal('file'), id: LocalId, version }, exact),
  Type.Object({ kind: Type.Literal('workspace-file'), id: LocalId }, exact),
  Type.Object({ kind: Type.Literal('presented-file'), sessionId: LocalId, id: LocalId }, exact),
  Type.Object({ kind: Type.Literal('file-change'), taskId: LocalId, taskVersion: version, id: LocalId }, exact),
  Type.Object({ kind: Type.Literal('turn-changes'), sessionId: LocalId, id: LocalId, file: Type.Optional(Type.Integer({ minimum: 0, maximum: 499 })) }, exact),
  Type.Object({ kind: Type.Literal('subagent'), taskId: LocalId, taskVersion: version, id: LocalId, attempt: version }, exact),
  Type.Object({ kind: Type.Literal('plugin'), pluginId: LocalId, id: LocalId }, exact),
])
export type Resource = Static<typeof ResourceSchema>
const selection = Type.Union([Type.String({ maxLength: 320 }), Type.Null()])
export const resourceTabLimit = 12
export const ResourceLayoutSchema = Type.Object(
  {
    version: Type.Literal(2),
    tabs: Type.Array(ResourceSchema, { maxItems: resourceTabLimit }),
    primary: selection,
    secondary: selection,
    active: selection,
    split: Type.Boolean(),
    ratio: Type.Number({ minimum: 20, maximum: 80 }),
    mode: Type.Union([Type.Literal('hidden'), Type.Literal('normal')]),
  },
  exact,
)
export type ResourceLayout = Static<typeof ResourceLayoutSchema>
export const SessionResourceLayoutSchema = Type.Object({ projectId: LocalId, conversationId: LocalId, layout: ResourceLayoutSchema }, exact)
export type SessionResourceLayout = Static<typeof SessionResourceLayoutSchema>

/** Legacy fields are admitted only at disk boundaries; live DTOs use v2. */
export const StoredResourceLayoutSchema = Type.Union([
  ResourceLayoutSchema,
  Type.Object(
    {
      ...ResourceLayoutSchema.properties,
      version: Type.Literal(1),
      conversationRatio: Type.Number({ minimum: 25, maximum: 75 }),
      mode: Type.Union([Type.Literal('hidden'), Type.Literal('normal'), Type.Literal('maximized')]),
    },
    exact,
  ),
])
export const StoredSessionResourceLayoutSchema = Type.Object({ ...SessionResourceLayoutSchema.properties, layout: StoredResourceLayoutSchema }, exact)

/** Deduplicate opens by immutable resource identity, independently of its renderer. */
export const resourceKey = (resource: Resource): string => {
  switch (resource.kind) {
    case 'native':
      return 'native:applications'
    case 'browser':
      return `browser:${resource.id}`
    case 'forge':
      return 'forge:pr'
    case 'file':
      return `file:${resource.id}:${resource.version}`
    case 'presented-file':
      return `presented-file:${resource.sessionId}:${resource.id}`
    case 'workspace-file':
      return `workspace-file:${resource.id}`
    case 'file-change':
      return `file-change:${resource.taskId}:${resource.taskVersion}:${resource.id}`
    case 'turn-changes':
      return `turn-changes:${resource.sessionId}:${resource.id}:${resource.file ?? 'summary'}`
    case 'plugin':
      return `plugin:${resource.pluginId}:${resource.id}`
    case 'subagent':
      return `subagent:${resource.taskId}:${resource.taskVersion}:${resource.id}:${resource.attempt}`
  }
}
/** Start an empty session without implicitly opening or reading a resource. */
export const emptyResourceLayout = (): ResourceLayout => ({ version: 2, tabs: [], primary: null, secondary: null, active: null, split: false, ratio: 50, mode: 'hidden' })
/** Repair dangling selections and duplicates without changing resource identity or granting authority. */
export const normalizeResourceLayout = (layout: Static<typeof StoredResourceLayoutSchema>): ResourceLayout => {
  const seen = new Set<string>()
  const tabs = layout.tabs.filter((tab): boolean => {
    const key = resourceKey(tab)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const keys = tabs.map(resourceKey)
  const primary = layout.primary && keys.includes(layout.primary) ? layout.primary : (keys[0] ?? null)
  const secondary = layout.secondary && keys.includes(layout.secondary) && layout.secondary !== primary ? layout.secondary : null
  const active = layout.active && keys.includes(layout.active) ? layout.active : primary
  return { version: 2, tabs, primary, secondary, active, split: layout.split && secondary !== null, ratio: layout.ratio, mode: layout.mode === 'maximized' ? 'normal' : layout.mode }
}
