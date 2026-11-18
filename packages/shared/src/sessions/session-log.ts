import { Type, type Static } from 'typebox'
import { LocalId, Revision } from '../common/identity.js'
import { LifecycleEventSchema } from '../tasks/lifecycle.js'
import { PresentedEventSchema } from '../resources/presented-files.js'
import { TodoWriteEventSchema } from '../tasks/todo.js'
import { CompactionEventSchema } from '../tasks/compaction.js'
import { PlanModeEventSchema } from '../tasks/plan-mode.js'
import { ForgeEventSchema } from '../capabilities/forge.js'
import { WorkflowEventSchema } from '../capabilities/workflow.js'
import { GoalEventSchema } from '../tasks/goal.js'
import { WorkspaceChangesEventSchema } from '../resources/workspace-changes.js'

const exact = { additionalProperties: false }
export const SessionHeaderSchema = Type.Object(
  {
    type: Type.Literal('session'),
    version: Type.Literal(2),
    id: Type.String(),
    projectId: Type.String(),
    createdAt: Revision,
    parentSession: Type.Optional(Type.String()),
    delegationDepth: Type.Optional(Revision),
    origin: Type.Optional(Type.Literal('subagent')),
    inheritedEventCount: Type.Optional(Revision),
    seedEventCount: Type.Optional(Revision),
  },
  exact,
)
export type SessionHeader = Static<typeof SessionHeaderSchema>
export const SessionOperationSchema = Type.Union([
  Type.Object(
    {
      type: Type.Literal('domain/event'),
      data: Type.Union([
        LifecycleEventSchema,
        PresentedEventSchema,
        TodoWriteEventSchema,
        PlanModeEventSchema,
        CompactionEventSchema,
        GoalEventSchema,
        ForgeEventSchema,
        WorkflowEventSchema,
        WorkspaceChangesEventSchema,
      ]),
    },
    exact,
  ),
  Type.Object(
    {
      type: Type.Enum([
        'record/created',

        'state/transition',
        'agent/state',
        'message/append',
        'message/reset',
        'request/record',
        'tool/intent',
        'tool/result',
        'run/record',
        'subagent/catalog',
        'delivery/record',
        'catalog/record',
        'conversation/record',
        'receipt/record',
        'context/record',
        'approval/asked',
        'approval/decided',
        'approval/policy',
      ]),
      data: Type.Unknown(),
    },
    exact,
  ),
])
export const SessionEventSchema = Type.Object(
  {
    type: Type.Literal('session/commit'),
    seq: Revision,
    time: Revision,
    key: Type.String(),
    revision: Revision,
    operations: Type.Array(SessionOperationSchema),
    metadata: Type.Unknown(),
  },
  exact,
)
export type SessionEvent = Static<typeof SessionEventSchema>
export type SessionOperation = Static<typeof SessionOperationSchema>
export const ChildSessionRefSchema = Type.Object({ id: LocalId, session: Type.String(), revision: Revision, version: Revision, attempt: Revision }, exact)
export type ChildSessionRef = Static<typeof ChildSessionRefSchema>
