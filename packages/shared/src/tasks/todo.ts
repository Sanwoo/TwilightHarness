import { Type, type Static } from 'typebox'
import { LocalId } from '../common/identity.js'
import type { LifecycleEvent } from './lifecycle.js'

const exact = { additionalProperties: false }
export const TodoItemSchema = Type.Object({ content: Type.String(), status: Type.Enum(['pending', 'in_progress', 'completed']) }, exact)
export type TodoItem = Static<typeof TodoItemSchema>
export const TodoWriteSchema = Type.Object({ todos: Type.Array(TodoItemSchema, { description: 'The COMPLETE list, replacing the previous list. An empty array clears it.' }) }, exact)
export const TodosSchema = Type.Union([Type.Array(TodoItemSchema), Type.Null()])
export const TodoResultSchema = Type.Object(
  {
    ...TodoWriteSchema.properties,
    counts: Type.Object({ pending: Type.Integer({ minimum: 0 }), inProgress: Type.Integer({ minimum: 0 }), completed: Type.Integer({ minimum: 0 }) }, exact),
  },
  exact,
)
export type TodoResult = Static<typeof TodoResultSchema>
export const TodoWriteEventSchema = Type.Object(
  { namespace: Type.Literal('harness.todo'), type: Type.Literal('todo/write'), id: LocalId, sessionId: LocalId, turnId: LocalId, callId: LocalId, ...TodoWriteSchema.properties },
  exact,
)
export type TodoWriteEvent = Static<typeof TodoWriteEventSchema>

export const todoResult = (todos: TodoItem[]): TodoResult => ({
  todos,
  counts: {
    pending: todos.filter((item) => item.status === 'pending').length,
    inProgress: todos.filter((item) => item.status === 'in_progress').length,
    completed: todos.filter((item) => item.status === 'completed').length,
  },
})

/** A finished Turn keeps its checklist; only a new Turn resets the current projection. */
export const projectTodos = (previous: TodoItem[] | null, event: TodoWriteEvent | LifecycleEvent): TodoItem[] | null =>
  event.type === 'todo/write' ? event.todos : event.type === 'turn/start' ? null : previous
