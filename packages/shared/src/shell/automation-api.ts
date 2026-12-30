import { Type, type Static } from 'typebox'
import { exact, Revision } from '../common/identity.js'
import { CommitInput } from '../common/ipc-contract.js'

export const DEFAULT_AUTOMATION_API_PORT = 4789
/** Maximum accepted external input context length (UTF-16 code units) for one local trigger run. */
export const AUTOMATION_API_INPUT_MAX_LENGTH = 4000
/** Minimum accepted token length in the wire/result schema. */
export const AUTOMATION_API_TOKEN_MIN_LENGTH = 16
export const AUTOMATION_API_TOKEN_MAX_LENGTH = 512
/** Recommended minimum length for newly generated tokens. */
export const MIN_AUTOMATION_API_TOKEN_LENGTH = 32

export const AutomationApiSettingsSchema = Type.Object({ enabled: Type.Boolean(), port: Type.Integer({ minimum: 1024, maximum: 65535 }) }, exact)
export type AutomationApiSettings = Static<typeof AutomationApiSettingsSchema>

export const AutomationApiViewSchema = Type.Object(
  {
    revision: Revision,
    enabled: Type.Boolean(),
    port: Type.Integer({ minimum: 1024, maximum: 65535 }),
    running: Type.Boolean(),
    boundPort: Type.Union([Type.Integer({ minimum: 1, maximum: 65535 }), Type.Null()]),
    tokenConfigured: Type.Boolean(),
    tokenHint: Type.Union([Type.String({ maxLength: 64 }), Type.Null()]),
  },
  exact,
)
export type AutomationApiView = Static<typeof AutomationApiViewSchema>

/** Optional untrusted event context attached to one POST /run call; never persisted or treated as approval. */
export const AutomationApiRunBodySchema = Type.Object({ input: Type.Optional(Type.String({ maxLength: AUTOMATION_API_INPUT_MAX_LENGTH })) }, exact)
export type AutomationApiRunBody = Static<typeof AutomationApiRunBodySchema>

export const AutomationApiSaveInput = Type.Object(
  {
    ...CommitInput.properties,
    settings: AutomationApiSettingsSchema,
    rotateToken: Type.Optional(Type.Boolean()),
  },
  exact,
)
export type AutomationApiSaveRequest = Static<typeof AutomationApiSaveInput>

export const AutomationApiSaveResultSchema = Type.Object(
  {
    view: AutomationApiViewSchema,
    token: Type.Optional(Type.String({ minLength: AUTOMATION_API_TOKEN_MIN_LENGTH, maxLength: AUTOMATION_API_TOKEN_MAX_LENGTH })),
  },
  exact,
)
export type AutomationApiSaveResult = Static<typeof AutomationApiSaveResultSchema>
