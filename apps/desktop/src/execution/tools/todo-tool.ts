import { type TodoResult, TodoWriteSchema, TodoResultSchema, todoResult } from '@workspace/shared/tasks'
import type { CapabilityState, ToolResult } from '@workspace/shared/capabilities'
import { defineTool, ToolExecutionError, type ToolContext, type ToolRegistry } from './tool-registry.ts'

export const todoDescription = (allowParallelInProgress: boolean): string =>
  'Replace the COMPLETE task list for your own Agent Session to track multi-step work; skip trivial tasks. Empty todos clears the list. ' +
  (allowParallelInProgress ? 'Mark actively worked tasks in_progress; several are allowed when work runs in parallel. ' : 'Keep at most one task in_progress. ') +
  'Mark finished tasks completed. Completing the list does not end the Turn or verify the work.'

/** Project the activation's policy without changing the registry's persisted implementation pins. */
export const todoCapabilities = (state: CapabilityState, allowParallelInProgress: boolean): CapabilityState => ({
  ...state,
  tools: state.tools.map((tool) => (tool.name === 'todo_write' ? { ...tool, description: todoDescription(allowParallelInProgress) } : tool)),
})

const pending = new WeakMap<ToolContext, TodoResult>()

/** The broker commits this executed value with the validated tool result, then publishes it. */
export const completedTodos = (context: ToolContext, result: ToolResult): TodoResult | undefined => {
  const value = pending.get(context)
  pending.delete(context)
  return result.error ? undefined : value
}

export const registerTodoTool = (registry: Pick<ToolRegistry, 'register'>): (() => void) =>
  registry.register(
    defineTool({
      name: 'todo_write',
      description: todoDescription(true),
      version: '1.0.0',
      parameters: TodoWriteSchema,
      roles: ['main', 'agent', 'browser'],
      initial: true,
      output: {
        schema: TodoResultSchema,
        render: (_args, value) => [{ type: 'text', text: `Updated todo list: ${value.counts.pending} pending, ${value.counts.inProgress} in progress, ${value.counts.completed} completed.` }],
        presentation: (_args, value) => ({ renderer: 'general:todo', data: value }),
      },
      execute: async (args, context) => {
        if (!context.todo || !context.sessionId) throw new ToolExecutionError('TODO_SESSION_REQUIRED', 'todo_write requires an owning Agent Session')
        const todos = args.todos.map((item) => ({ ...item, content: item.content.trim() }))
        if (todos.some((item) => !item.content)) throw new ToolExecutionError('INVALID_TODOS', 'Todo content must be non-empty after trimming')
        if (new Set(todos.map((item) => item.content)).size !== todos.length) throw new ToolExecutionError('INVALID_TODOS', 'Duplicate todo content after trimming')
        const result = todoResult(todos)
        if (!context.todo.allowParallelInProgress && result.counts.inProgress > 1) throw new ToolExecutionError('INVALID_TODOS', 'At most one task may be in_progress')
        context.signal.throwIfAborted()
        pending.set(context, result)
        return result
      },
    }),
  )
