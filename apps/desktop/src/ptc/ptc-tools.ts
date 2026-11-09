import { PtcRunResultSchema, RunCodeInputSchema, type RunCodeInput } from '@workspace/shared'
import { defineTool, ToolExecutionError, type ToolRegistry } from '../tools/tool-registry.ts'

export const registerPtcTool = (registry: Pick<ToolRegistry, 'register'>): (() => void) =>
  registry.register(
    defineTool({
      name: 'run_code',
      version: '1.0.0',
      description:
        'Execute TypeScript in OS-confined standalone Node. Await tools.name(args) from this actor’s visible tool snapshot. Print or return curated JSON/text; image references are attached. Syntax and memory retention follow the current settings. One-time wider sandbox access requires justification and approval; nested tools retain their own checks. External effects are never automatically replayed.',
      parameters: RunCodeInputSchema,
      roles: ['main', 'agent'],
      permission: 'file',
      initial: true,
      authorize: async (args, context): Promise<void> => {
        if (!context.ptc) throw new ToolExecutionError('PTC_UNAVAILABLE', 'Node PTC host is unavailable')
        await context.ptc.authorize(args as RunCodeInput)
      },
      approval: (_args, context) => context.ptc!.approval(),
      output: {
        schema: PtcRunResultSchema,
        render: (_args, value) => [
          {
            type: 'text' as const,
            text: [...value.logs, ...(value.value === undefined ? [] : [JSON.stringify(value.value)]), ...(value.error ? [`${value.error.kind}: ${value.error.message}`] : [])].join('\n'),
          },
          ...value.content,
        ],
        failure: (value) =>
          value.error
            ? {
                code: value.error.kind === 'abort' ? (value.dispatched ? 'ABORTED' : 'ABORTED_BEFORE_DISPATCH') : `PTC_${value.error.kind.toUpperCase().replaceAll('-', '_')}`,
                name: 'ProgramExecutionError',
                message: value.error.message,
              }
            : undefined,
        presentation: (args, value) => ({ renderer: 'general:ptc', data: { ...value, code: args.code, description: args.description } }),
      },
      execute: async (args, context) => context.ptc!.execute(args, context),
    }),
  )
