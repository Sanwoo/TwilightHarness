import { Type, type Static } from 'typebox'

const exact = { additionalProperties: false }
const id = Type.String({ pattern: '^[a-zA-Z0-9_-]{1,128}$' })
const version = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
/** Only implemented resource kinds are admitted; identity contains no path, body or executable options. */
export const ResourceSchema = Type.Union([
  Type.Object({ kind: Type.Literal('native'), id: Type.Literal('applications') }, exact),
  Type.Object({ kind: Type.Literal('browser'), id }, exact),
  Type.Object({ kind: Type.Literal('forge'), id: Type.Literal('pr') }, exact),
  Type.Object({ kind: Type.Literal('file'), id, version }, exact),
  Type.Object({ kind: Type.Literal('workspace-file'), id }, exact),
  Type.Object({ kind: Type.Literal('presented-file'), sessionId: id, id }, exact),
  Type.Object({ kind: Type.Literal('file-change'), taskId: id, taskVersion: version, id }, exact),
  Type.Object({ kind: Type.Literal('turn-changes'), sessionId: id, id, file: Type.Optional(Type.Integer({ minimum: 0, maximum: 499 })) }, exact),
  Type.Object({ kind: Type.Literal('subagent'), taskId: id, taskVersion: version, id, attempt: version }, exact),
  Type.Object({ kind: Type.Literal('plugin'), pluginId: id, id }, exact),
])
export type Resource = Static<typeof ResourceSchema>
const selection = Type.Union([Type.String({ maxLength: 320 }), Type.Null()])
export const resourceTabLimit = 12
export const ResourceLayoutSchema = Type.Object(
  {
    version: Type.Literal(1),
    tabs: Type.Array(ResourceSchema, { maxItems: resourceTabLimit }),
    primary: selection,
    secondary: selection,
    active: selection,
    split: Type.Boolean(),
    ratio: Type.Number({ minimum: 20, maximum: 80 }),
    conversationRatio: Type.Number({ minimum: 25, maximum: 75 }),
    mode: Type.Union([Type.Literal('hidden'), Type.Literal('normal'), Type.Literal('maximized')]),
  },
  exact,
)
export type ResourceLayout = Static<typeof ResourceLayoutSchema>
export const SessionResourceLayoutSchema = Type.Object({ projectId: id, conversationId: id, layout: ResourceLayoutSchema }, exact)
export type SessionResourceLayout = Static<typeof SessionResourceLayoutSchema>

/** Deduplicate opens by immutable resource identity, independently of its renderer. */
export const resourceKey = (resource: Resource): string =>
  resource.kind === 'native'
    ? 'native:applications'
    : resource.kind === 'browser'
      ? `browser:${resource.id}`
      : resource.kind === 'forge'
        ? 'forge:pr'
        : resource.kind === 'file'
          ? `file:${resource.id}:${resource.version}`
          : resource.kind === 'presented-file'
            ? `presented-file:${resource.sessionId}:${resource.id}`
            : resource.kind === 'workspace-file'
              ? `workspace-file:${resource.id}`
              : resource.kind === 'file-change'
                ? `file-change:${resource.taskId}:${resource.taskVersion}:${resource.id}`
                : resource.kind === 'turn-changes'
                  ? `turn-changes:${resource.sessionId}:${resource.id}:${resource.file ?? 'summary'}`
                  : resource.kind === 'plugin'
                    ? `plugin:${resource.pluginId}:${resource.id}`
                    : `subagent:${resource.taskId}:${resource.taskVersion}:${resource.id}:${resource.attempt}`
/** Start an empty session without implicitly opening or reading a resource. */
export const emptyResourceLayout = (): ResourceLayout => ({ version: 1, tabs: [], primary: null, secondary: null, active: null, split: false, ratio: 50, conversationRatio: 55, mode: 'hidden' })
/** Repair dangling selections and duplicates without changing resource identity or granting authority. */
export const normalizeResourceLayout = (layout: ResourceLayout): ResourceLayout => {
  const tabs = layout.tabs.filter((tab, index, all): boolean => all.findIndex((other): boolean => resourceKey(other) === resourceKey(tab)) === index)
  const keys = tabs.map(resourceKey)
  const primary = layout.primary && keys.includes(layout.primary) ? layout.primary : (keys[0] ?? null)
  const secondary = layout.secondary && keys.includes(layout.secondary) && layout.secondary !== primary ? layout.secondary : null
  const active = layout.active && keys.includes(layout.active) ? layout.active : primary
  return { ...layout, tabs, primary, secondary, active, split: layout.split && secondary !== null }
}
