import type { CapabilityPin } from '@workspace/shared'
import { ToolCapabilityPinSchema, capabilityPinKey } from '@workspace/shared/capabilities'
import { createSerialQueue, parseDto } from '@workspace/shared/common'
import { Type } from 'typebox'
import { openDurableStore } from '../../storage/durable-store.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'

const StateSchema = Type.Object({ revision: Type.Integer({ minimum: 0 }), pins: Type.Array(ToolCapabilityPinSchema, { maxItems: 4096, uniqueItems: true }) }, { additionalProperties: false })
export interface McpCatalogStore {
  pins: () => CapabilityPin[]
  remember: (pins: readonly CapabilityPin[]) => Promise<void>
  drain: () => Promise<void>
  recover: () => Promise<void>
  close: () => Promise<void>
}

/** Durable, Host-observed versions make withdrawal verifiable after restart without storing schemas or transport state. */
export const openMcpCatalog = async (directory: string, freeze: () => void): Promise<McpCatalogStore> => {
  const store = await openDurableStore({
    directory,
    name: 'mcp-catalog',
    limit: 1024 * 1024,
    initial: { revision: 0, pins: [] },
    validate: (value) => parseDto(StateSchema, value),
    onWriteFailure: freeze,
  })
  const queue = createSerialQueue()
  let closed = false
  return {
    pins: () => store.select((state) => state.pins),
    remember: (pins) =>
      queue.run(async (): Promise<void> => {
        if (closed) throw new Error('MCP catalog closed')
        const state = store.read()
        const entries = new Map(state.pins.map((pin) => [capabilityPinKey(pin), pin]))
        pins.forEach(({ name, version, hash }) => {
          const pin = { name, version, hash }
          entries.set(JSON.stringify([name, version, hash]), pin)
        })
        if (entries.size === state.pins.length) return
        if (entries.size > 4096) throw new ToolExecutionError('MCP_CATALOG_LIMIT', 'MCP 工具版本记录超过 4096 项上限，已保留上一完整目录。')
        await store.commit(
          state.revision,
          () => {
            if (closed) throw new Error('MCP catalog closed')
          },
          (current) => ({ revision: current.revision + 1, pins: [...entries.values()] }),
        )
      }),
    drain: async () => {
      await queue.drain()
      await store.drain()
    },
    recover: async () => {
      await queue.drain()
      await store.recover()
    },
    close: async () => {
      await queue.drain()
      closed = true
      await store.close()
    },
  }
}
