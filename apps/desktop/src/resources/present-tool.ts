import { type PresentResult, PresentResultSchema, presentParameters } from '@workspace/shared/resources'
import type { ToolResult } from '@workspace/shared/capabilities'
import { defineTool, ToolExecutionError, type ToolContext, type ToolRegistry } from '../execution/tools/tool-registry.ts'

const pending = new WeakMap<ToolContext, PresentResult>()

/** Consume only this implementation's executed declaration, after final result validation and hooks. */
export const completedPresentation = (context: ToolContext, result: ToolResult): PresentResult | undefined => {
  const delivery = pending.get(context)
  pending.delete(context)
  return result.error ? undefined : delivery
}

export const registerPresentTool = (registry: Pick<ToolRegistry, 'register'>, maxFiles = 8): (() => void) =>
  registry.register(
    defineTool({
      name: 'present',
      description:
        'Declare existing accessible regular files as final deliverables. Use files: [{path, description?}]. Relative paths use the Session cwd. Absolute paths may use any authorized directory. Users preview or open the current source files; contents are not copied. Files in a private shell sandbox must first be written to a Session-accessible location.',
      version: '1.0.0',
      parameters: presentParameters(maxFiles),
      roles: ['main', 'agent'],
      permission: 'file',
      initial: true,
      output: {
        schema: PresentResultSchema,
        render: (_args, value) => [{ type: 'text', text: value.files.map((file) => `Presented ${file.path}`).join('\n') }],
      },
      execute: async (args, context) => {
        if (!context.present) throw new ToolExecutionError('PRESENT_UNAVAILABLE', 'present requires an agent Session with an open turn and working directory')
        const result = context.present(args.files)
        context.signal.throwIfAborted()
        pending.set(context, result)
        return result
      },
    }),
  )
