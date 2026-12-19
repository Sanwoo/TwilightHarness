import type { JsonValue } from '@workspace/shared/common'
import type { validateWorkflowAgentOptions } from './workflow-validation.ts'
import { createWorkflowHooks } from './workflow-hooks.ts'

/** Installed in a separate language realm in the supervised process. Only JSON strings cross its hidden bridge. */
export const installWorkflowHooks = (
  transport: (text: string) => Promise<string>,
  input: { args?: Record<string, JsonValue>; concurrency: number },
  validateOptions: typeof validateWorkflowAgentOptions,
): { finish: (value: unknown) => Promise<string>; failure: (message: string) => string } => createWorkflowHooks(transport, input, validateOptions)
