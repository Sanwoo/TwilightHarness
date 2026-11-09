import { Socket } from 'node:net'
import { Script, createContext } from 'node:vm'
import { installWorkflowHooks } from './workflow-runtime.ts'
import { validateWorkflowAgentOptions } from './workflow-validation.ts'
import type { WorkflowInput, WorkflowResult } from '@workspace/shared'

// B12 owns real process confinement and tree cancellation. VM only limits the script's language scope.
const channel = new Socket({ fd: 7, readable: true, writable: true })
const pending = new Map<number, (text: string) => void>()
let sequence = 0
let buffer = ''
const rpc = (text: string): Promise<string> => {
  const args = JSON.parse(text) as { method: string; args: unknown }
  const id = ++sequence
  const frame = `${JSON.stringify({ type: 'tool', id, name: args.method === 'result' ? 'workflow_result' : 'workflow', args })}\n`
  if (Buffer.byteLength(frame) > 1048576 || pending.size >= 64) return Promise.reject(new Error('Workflow control limit exceeded'))
  return new Promise((resolve, reject) => {
    pending.set(id, resolve)
    channel.write(frame, (error): void => {
      if (error) {
        pending.delete(id)
        reject(error)
      }
    })
  })
}
channel.setEncoding('utf8')
channel.on('data', (text: string): void => {
  buffer += text
  if (Buffer.byteLength(buffer) > 2097152) process.exit(72)
  let newline: number
  while ((newline = buffer.indexOf('\n')) >= 0) {
    const frame = JSON.parse(buffer.slice(0, newline)) as { type: string; id: number; result: unknown }
    buffer = buffer.slice(newline + 1)
    const resolve = pending.get(frame.id)
    if (frame.type !== 'result' || !resolve) process.exit(72)
    pending.delete(frame.id)
    resolve(JSON.stringify(frame.result))
  }
})
channel.on('error', (): never => process.exit(72))
channel.on('close', (): never => process.exit(72))
const drive = async (): Promise<void> => {
  const raw = JSON.parse(await rpc(JSON.stringify({ method: 'init', args: null }))) as { value: WorkflowInput & { concurrency: number } }
  const init = raw.value
  const context = createContext(Object.create(null) as object, { codeGeneration: { strings: false, wasm: false } })
  // No host objects, errors or promises are made available to the script. The bridge is captured
  // in the hooks' private closure and removed before the separate script body is evaluated.
  Object.assign(context, {
    __workflowTransport: async (text: string): Promise<string> => {
      return rpc(text)
    },
  })
  // Preserve JSON keys such as __proto__ while creating realm-owned data.
  const initJson = JSON.stringify({ args: init.args, concurrency: init.concurrency })
  const hooks = new Script(
    `(() => { const transport = globalThis.__workflowTransport; delete globalThis.__workflowTransport; globalThis.console = undefined; return (${installWorkflowHooks.toString()})(transport, JSON.parse(${JSON.stringify(initJson)}), (${validateWorkflowAgentOptions.toString()})); })()`,
  ).runInContext(context) as ReturnType<typeof installWorkflowHooks>
  let completion: WorkflowResult
  try {
    const value: unknown = await new Script(`(async () => {\n${init.script}\n})()`, { filename: `workflow:${init.meta.name}` }).runInContext(context, { timeout: 5000 })
    completion = JSON.parse(await hooks.finish(value)) as WorkflowResult
  } catch (error: unknown) {
    const message = error && typeof error === 'object' && 'code' in error ? `${String(error.code)}: ${String(error)}` : String(error)
    completion = JSON.parse(hooks.failure(message)) as WorkflowResult
  }
  await rpc(JSON.stringify({ method: 'complete', args: completion }))
}
void drive().then(
  (): never => process.exit(0),
  (error: unknown): never => {
    process.stderr.write(String(error))
    process.exit(72)
  },
)
