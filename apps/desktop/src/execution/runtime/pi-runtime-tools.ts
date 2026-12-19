/** Pi typed proxy tool materialization: only main-acknowledged declarations become executable tools. */
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { TSchema } from 'typebox'
import { requestFromMain } from './pi-runtime-request.ts'
import type { PiReply } from './runtime-protocol.ts'
import type { PiRunState } from './pi-runtime-types.ts'

const createPiTool = <T extends TSchema>(state: PiRunState, name: string, parameters: T, description: string): AgentTool<T, null> => ({
  name,
  label: name,
  description,
  parameters,
  executionMode: 'parallel',
  /** Main checks the acknowledged intent again immediately before the actual operation. */
  execute: async (id: string): Promise<{ content: NonNullable<PiReply['modelContent']>; details: null; isError: boolean; terminate: boolean }> => {
    const result = await requestFromMain(state, { kind: 'tool', callId: id })
    state.stopped ||= result.stop
    return {
      content: 'modelContent' in result && result.modelContent ? result.modelContent : [{ type: 'text', text: result.text }],
      details: null,
      isError: result.isError,
      terminate: result.stop,
    }
  },
})

/** Materialize only selected definitions; metadata alone never registers an executable tool. */
export const piDefinitions = (state: PiRunState, names: string[]): AgentTool[] =>
  state.declarations.filter((entry) => names.includes(entry.name)).map((entry) => createPiTool(state, entry.name, entry.parameters as TSchema, entry.description))
