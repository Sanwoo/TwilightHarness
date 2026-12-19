/**
 * Module: capabilities/native/native-contracts
 * Responsibility: native capability DTO schemas, session/view contracts and service interfaces.
 * Boundary: type-only/shared schema definitions; no Electron or persistence logic.
 */
import {
  type ImageAttachmentRef,
  type NativeApps,
  type NativeObservation,
  type NativeResult,
  type NativeSelection,
  type NativeSessionView,
  type NativeStatus,
  type NativeToolInput,
  NativeIdentitySchema,
  NativeWindowSchema,
} from '@workspace/shared/capabilities'
import { JsonValueSchema } from '@workspace/shared/common'
import type { OperationApprovalScope } from '@workspace/shared/tasks'
import { Type, type Static } from 'typebox'
import type { NativeRuntime } from './native-runtime.ts'

export const exact = { additionalProperties: false }
export const selectedSchema = Type.Object(
  {
    appHandle: Type.String(),
    authorization: NativeIdentitySchema,
    pid: Type.Union([Type.Integer(), Type.Null()]),
    bundleId: Type.Optional(Type.String()),
    name: Type.Optional(Type.String()),
    applicationIcon: Type.Optional(Type.String()),
  },
  exact,
)
export const runningSchema = Type.Array(Type.Object({ pid: Type.Integer({ minimum: 1 }), name: Type.String(), bundleId: Type.Optional(Type.String()) }, exact), { maxItems: 1000 })
export const captureSchema = Type.Object(
  {
    mimeType: Type.Literal('image/png'),
    data: Type.String({ maxLength: 32000000 }),
    pixelWidth: Type.Integer({ minimum: 1 }),
    pixelHeight: Type.Integer({ minimum: 1 }),
    bounds: NativeWindowSchema.properties.bounds,
    coordinateSpace: Type.Literal('window-points'),
    windowId: NativeWindowSchema.properties.windowId,
  },
  exact,
)
export const osSchema = Type.Object(
  { accessibility: Type.Boolean(), screenRecording: Type.Boolean(), helper: JsonValueSchema, parent: JsonValueSchema, launchApplication: Type.Optional(JsonValueSchema) },
  exact,
)

export interface Selection {
  value: NativeSelection
  appHandle: string
  session: Session
  revoked: number
}
export interface Observation {
  value: NativeObservation
  time: number
}
export interface Screenshot {
  id: string
  snapshotId: string
  appHandle: string
  value: Omit<Static<typeof captureSchema>, 'data'>
  ref?: ImageAttachmentRef
}
export interface Session {
  id: string
  runtime: NativeRuntime
  abort: AbortController
  selections: Map<string, Selection>
  observations: Map<string, Observation>
  screenshots: Map<string, Screenshot>
  view: NativeSessionView
}
export interface NativeBinding {
  prepare: (input: NativeToolInput) => Promise<void>
  approval: () => OperationApprovalScope | undefined
  denied: () => Promise<void>
  execute: (input: NativeToolInput) => Promise<NativeResult>
}
export interface NativeService {
  status: () => Promise<NativeStatus>
  discover: (query?: string) => Promise<NativeApps>
  inspect: (selector: string) => Promise<NativeSelection>
  describe: (selectionId: string) => NativeSelection | undefined
  consent: (selectionId: string, decision: 'always' | 'deny') => Promise<NativeStatus>
  revoke: (id: string) => Promise<NativeStatus>
  permission: (permission: 'accessibility' | 'screenRecording', action: 'request' | 'settings') => Promise<NativeStatus>
  bind: (options: {
    sessionId: string
    signal: AbortSignal
    guard: () => Promise<void>
    approvedSelection?: boolean
    saveImages?: (images: { data: Buffer; mediaType: 'image/png'; name: string }[]) => Promise<ImageAttachmentRef[]>
  }) => NativeBinding
  view: (sessionId: string) => NativeSessionView
  authorizeImage: (sessionId: string, ref: ImageAttachmentRef) => void
  cancel: (sessionId: string) => Promise<void>
  suspend: () => Promise<void>
  close: () => Promise<void>
}
