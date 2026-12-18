import { Type, type Static } from 'typebox'
import { Sha256Schema } from '../common/hash.js'
import type { IpcMethod, IpcMethodsBridge } from '../common/ipc-contract.js'
import { ImageAttachmentRefSchema } from './tools.js'
import { JsonValueSchema } from '../common/json.js'
import { ResourceScopeSchema } from '../resources/resource-workspace.js'

const exact = { additionalProperties: false }
const token = Type.String({ minLength: 1, maxLength: 256 })
const windowId = Type.Integer({ minimum: 1, maximum: 4294967295 })
const point = Type.Number({ minimum: 0, maximum: 100000 })
const index = Type.Integer({ minimum: 0, maximum: 10000 })
const modifier = Type.Enum(['command', 'control', 'option', 'shift', 'fn'])
const modifiers = Type.Optional(Type.Array(modifier, { maxItems: 5 }))
export type NativeKeyModifier = Static<typeof modifier>
const app = { appHandle: token }
const observed = { ...app, snapshotId: token }
const coordinate = { ...observed, windowId, screenshotId: token }
const operation = <M extends string, P extends import('typebox').TProperties>(
  method: M,
  properties: P,
): import('typebox').TObject<{ method: import('typebox').TLiteral<M>; params: import('typebox').TObject<P> }> =>
  Type.Object({ method: Type.Literal(method), params: Type.Object(properties, exact) }, exact)

/** Native is a direct B07 tool. Coordinates are pixels in the exact returned screenshot. */
export const NativeToolInputSchema = Type.Union([
  operation('getCapabilities', {}),
  operation('listApps', {}),
  operation('findApps', { query: Type.String({ minLength: 1, maxLength: 4096 }) }),
  operation('getApp', { selector: Type.String({ minLength: 1, maxLength: 4096 }) }),
  operation('listWindows', app),
  operation('getState', { ...app, windowId: Type.Optional(windowId), includeMenus: Type.Optional(Type.Boolean()), details: Type.Optional(Type.Boolean()) }),
  operation('screenshot', { ...observed, windowId }),
  operation('click', { ...observed, elementIndex: index }),
  operation('click', {
    ...coordinate,
    x: point,
    y: point,
    mouseButton: Type.Optional(Type.Enum(['left', 'right', 'middle'])),
    holdMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 5000 })),
    modifiers,
  }),
  operation('setValue', { ...observed, elementIndex: index, value: Type.String({ maxLength: 32768 }) }),
  operation('performSecondaryAction', { ...observed, elementIndex: index, action: Type.String({ minLength: 1, maxLength: 256 }) }),
  operation('typeText', { ...observed, windowId, text: Type.String({ maxLength: 32768 }) }),
  operation('pressKey', { ...observed, windowId, key: Type.String({ minLength: 1, maxLength: 100 }), modifiers }),
  operation('scroll', { ...coordinate, x: point, y: point, deltaLinesX: Type.Integer({ minimum: -10, maximum: 10 }), deltaLinesY: Type.Integer({ minimum: -10, maximum: 10 }) }),
  operation('drag', { ...coordinate, fromX: point, fromY: point, toX: point, toY: point, mouseButton: Type.Optional(Type.Enum(['left', 'right', 'middle'])), modifiers }),
  operation('activate', { ...observed, reason: Type.String({ minLength: 1, maxLength: 1000 }) }),
  operation('show', { ...observed, windowId: Type.Optional(windowId) }),
])
export type NativeToolInput = Static<typeof NativeToolInputSchema>

/** Normalize a chord into the helper's single key and modifiers; use "plus" within a chord. */
export const normalizeNativeKeyChord = (key: string, modifiers: readonly NativeKeyModifier[] = []): { key: string; modifiers: NativeKeyModifier[] } => {
  const value = key.trim().toLowerCase()
  const parts = value === '+' ? [value] : value.split('+').map((part) => part.trim())
  const base = parts.at(-1)
  if (!base) throw new Error('组合键缺少按键；加号组合请使用 cmd+plus。')
  const prefixes = parts.slice(0, -1).map((name): NativeKeyModifier => {
    const canonical = name === 'cmd' ? 'command' : name === 'ctrl' ? 'control' : name === 'alt' ? 'option' : name
    const selected = modifier.enum.find((value) => value === canonical)
    if (!selected) throw new Error(`无效的组合键修饰键：${name || '空值'}。请使用 cmd+a 或 shift+tab。`)
    return selected
  })
  return { key: base, modifiers: [...new Set([...modifiers, ...prefixes])] }
}

export const NativeIdentitySchema = Type.Object(
  { id: Sha256Schema, name: Type.String({ maxLength: 4096 }), executablePath: Type.Optional(Type.String({ maxLength: 32768 })), persistable: Type.Boolean() },
  exact,
)
export type NativeIdentity = Static<typeof NativeIdentitySchema>
export const NativeSelectionSchema = Type.Object(
  { selectionId: token, identity: NativeIdentitySchema, bundleId: Type.Optional(Type.String()), pid: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]) },
  exact,
)
export type NativeSelection = Static<typeof NativeSelectionSchema>
const applicationPermission = Type.Object(
  { identity: NativeIdentitySchema, revoked: Type.Integer({ minimum: 0 }), always: Type.Boolean(), sessions: Type.Record(Type.String(), Type.Enum(['allow', 'deny'])) },
  exact,
)
export const NativePermissionsSchema = Type.Object({ revision: Type.Integer({ minimum: 0 }), applications: Type.Record(Sha256Schema, applicationPermission) }, exact)
export type NativePermissions = Static<typeof NativePermissionsSchema>

export const NativeBoundsSchema = Type.Object({ x: Type.Number(), y: Type.Number(), width: Type.Number({ minimum: 0 }), height: Type.Number({ minimum: 0 }) }, exact)
export const NativeWindowSchema = Type.Object(
  {
    windowId,
    pid: Type.Integer({ minimum: 1 }),
    appName: Type.String(),
    title: Type.String(),
    bounds: NativeBoundsSchema,
    isOnScreen: Type.Boolean(),
    onCurrentSpace: Type.Union([Type.Boolean(), Type.Null()]),
  },
  exact,
)
export const NativeObservationSchema = Type.Object(
  {
    appHandle: token,
    pid: Type.Integer({ minimum: 1 }),
    windowId: Type.Union([windowId, Type.Null()]),
    focusedWindowId: Type.Union([windowId, Type.Null()]),
    snapshotId: token,
    tree: Type.String({ maxLength: 2000000 }),
    elements: Type.Array(JsonValueSchema, { maxItems: 2000 }),
    windows: Type.Array(NativeWindowSchema, { maxItems: 1000 }),
    truncated: Type.Boolean(),
  },
  exact,
)
export type NativeObservation = Static<typeof NativeObservationSchema>
export const NativeAppSchema = Type.Object(
  { id: Type.String(), displayName: Type.String(), isRunning: Type.Boolean(), pid: Type.Optional(Type.Integer({ minimum: 1 })), path: Type.Optional(Type.String()) },
  exact,
)
export const NativeAppsSchema = Type.Array(NativeAppSchema, { maxItems: 1000 })
export type NativeApps = Static<typeof NativeAppsSchema>
export const NativeResultSchema = Type.Object({ method: Type.String(), value: JsonValueSchema, screenshot: Type.Optional(ImageAttachmentRefSchema) }, exact)
export type NativeResult = Static<typeof NativeResultSchema>
export const NativeSessionViewSchema = Type.Object(
  {
    selection: Type.Union([NativeSelectionSchema, Type.Null()]),
    appHandle: Type.Union([token, Type.Null()]),
    observation: Type.Union([NativeObservationSchema, Type.Null()]),
    lastResult: Type.Union([NativeResultSchema, Type.Null()]),
    error: Type.Union([Type.String({ maxLength: 2000 }), Type.Null()]),
  },
  exact,
)
export type NativeSessionView = Static<typeof NativeSessionViewSchema>
export const NativeStatusSchema = Type.Object(
  {
    phase: Type.Enum(['ready', 'unsupported', 'missing', 'failed']),
    platform: Type.String(),
    helper: Type.String(),
    signing: Type.Literal('development-adhoc'),
    message: Type.String(),
    os: Type.Object({ accessibility: Type.Boolean(), screenRecording: Type.Boolean(), details: JsonValueSchema }, exact),
    applications: Type.Array(applicationPermission, { maxItems: 1000 }),
  },
  exact,
)
export type NativeStatus = Static<typeof NativeStatusSchema>
export const NativeInspectInput = Type.Object({ selector: Type.String({ minLength: 1, maxLength: 4096 }) }, exact)
export const NativeConsentInput = Type.Object({ selectionId: token, decision: Type.Enum(['always', 'deny']) }, exact)
export const NativeRevokeInput = Type.Object({ id: NativeIdentitySchema.properties.id }, exact)
export const NativePermissionInput = Type.Object({ permission: Type.Enum(['accessibility', 'screenRecording']), action: Type.Enum(['request', 'settings']) }, exact)
export const NativeDiscoverInput = Type.Object({ query: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })) }, exact)
export const NativeExecuteInput = Type.Object({ scope: ResourceScopeSchema, input: NativeToolInputSchema }, exact)
export const NativeImageInput = Type.Object({ scope: ResourceScopeSchema, ref: ImageAttachmentRefSchema }, exact)
export const NativeImageSchema = Type.Object({ data: Type.String({ maxLength: 48000000 }), mediaType: Type.String() }, exact)
export const nativeChannels = {
  status: 'native:status',
  discover: 'native:discover',
  inspect: 'native:inspect',
  consent: 'native:consent',
  revoke: 'native:revoke',
  permission: 'native:permission',
  execute: 'native:execute',
  view: 'native:view',
  image: 'native:image',
  cancel: 'native:cancel',
  changed: 'native:changed',
} as const
export const nativeMethods = {
  getNativeStatus: { channel: nativeChannels.status, input: Type.Object({}, exact), output: NativeStatusSchema, noInput: true },
  discoverNativeApps: { channel: nativeChannels.discover, input: NativeDiscoverInput, output: NativeAppsSchema },
  inspectNativeApp: { channel: nativeChannels.inspect, input: NativeInspectInput, output: NativeSelectionSchema },
  requestNativeConsent: { channel: nativeChannels.consent, input: NativeConsentInput, output: NativeStatusSchema },
  revokeNativeConsent: { channel: nativeChannels.revoke, input: NativeRevokeInput, output: NativeStatusSchema },
  requestNativeOsPermission: { channel: nativeChannels.permission, input: NativePermissionInput, output: NativeStatusSchema },
  executeNative: { channel: nativeChannels.execute, input: NativeExecuteInput, output: NativeResultSchema },
  getNativeView: { channel: nativeChannels.view, input: ResourceScopeSchema, output: NativeSessionViewSchema },
  getNativeImage: { channel: nativeChannels.image, input: NativeImageInput, output: NativeImageSchema },
} as const satisfies Record<string, IpcMethod>
export type NativeBridge = IpcMethodsBridge<typeof nativeMethods> & {
  cancelNative: (input: Static<typeof ResourceScopeSchema>) => Promise<void>
  onNativeChanged: (listener: () => void) => () => void
}
