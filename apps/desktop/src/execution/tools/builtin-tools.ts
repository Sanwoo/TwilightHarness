import { Type } from 'typebox'
import { exact, type JsonValue, JsonValueSchema, parseDto } from '@workspace/shared/common'
import { type ToolContent, ImageAttachmentRefSchema } from '@workspace/shared/capabilities'
import { piToolSchemas, roleTools, subagentToolSchemas, teamToolSchemas, UserQuestionResultSchema, ReviewResultSchema } from '@workspace/shared/tasks'
import { scheduleToolSchemas } from '@workspace/shared/schedules'
import type { ToolRegistry } from './tool-registry.ts'

const descriptions: Record<keyof typeof piToolSchemas, string> = {
  schedule_create:
    'Create a schedule in the current project using one selector: after_seconds, at, every_seconds (>=60), daily, weekly, cron or rrule. Local times need explicit UTC/IANA time_zone. Optional policy sets jitter/expiry/maxRuns/overlap/retry. Target defaults to this Session; new-session supports optional model, worktree and unattended executionPolicy. Requires native confirmation; runs only while the app is running. Subagents cannot use schedules; command/script schedules are hidden from Agent tools.',
  schedule_list:
    'List manageable (session and new-session) schedules in the current project as safe summaries without prompt content, including status, scheduledAt, target summary, policy and pending launch state, without waking sessions.',
  schedule_update:
    'Update a schedule in the current project (title, prompt, timing selector including rrule, policy, or new-session model/worktree/executionPolicy). Requires native user confirmation. Equivalent timing keeps its anchor. Ended or pending-launch schedules cannot be modified.',
  schedule_delete:
    'Delete a schedule in the current project while retaining run history. Requires native user confirmation. Schedules with a pending launch cannot be deleted; already accepted Inbox messages remain.',
  schedule_pause:
    'Pause an active periodic session/new-session schedule in the current project. Requires native user confirmation. One-shot and command/script schedules cannot be paused through Agent tools.',
  schedule_resume:
    'Resume a paused periodic session/new-session schedule in the current project after rechecking the current model route and permissions. Requires native user confirmation and resets the next occurrence after now; missed occurrences are not replayed.',
  schedule_run:
    'Immediately run an active session/new-session schedule in the current project as a manual run after native user confirmation. Does not change the schedule anchor and does not count toward maxRuns.',
  spawn_teammate: 'Lead only: create a named durable teammate using the current team expectedRevision. Members share the workspace; no worktree isolation.',
  list_agents: 'Read the Lead, named teammates, exact child IDs, provisioning phases, runtime availability and teamRevision.',
  send_message: 'Send a sender-framed message to a named teammate or lead. Steers a running target or explicitly resumes an inactive teammate through the basic child Host.',
  team_wait: 'Observe the next Team task, message or member activity after this call starts. Never wakes a member; returns noProgress when no peer is running or provisioning.',
  team_task_create: 'Create an unowned pending Team task with the current team expectedRevision. writeScopes are advisory workspace-relative prefixes.',
  team_task_get: 'Read a complete current Team task, including deleted tombstones, owner, revision, blockers and overlap warnings.',
  team_task_list: 'List non-deleted shared tasks and teamRevision. Read current task revisions before every change.',
  team_task_update:
    'Compare-and-set a fixed task action using expectedRevision. Owner or Lead can release/complete/reopen; only Lead can reassign. Reassign only changes the record and never starts or stops workers.',
  spawn_agent: 'Start an independent local Pi child and return its accepted childId immediately. Delivery defaults to parent; caller delivery is collected with wait_agent.',
  fork_agent: "Start a local Pi child seeded with this agent's committed conversation. Captures current model, cwd and permissions.",
  send_agent: 'Send to a direct child; steer a running child or start a new activation of a finished child.',
  followup_agent: 'Queue a follow-up for a direct child. A cold resume uses its saved configuration.',
  wait_agent: 'Wait for the selected direct children and their actual cleanup, up to timeoutMs. Cancelling this wait does not stop the children.',
  inspect_agents: 'List direct children and residency without loading their transcripts or starting execution.',
  interrupt_agent: 'Stop only the selected child execution; its descendants continue.',
  dispose_agent: 'Dispose the selected child and its descendants, waiting for actual resource cleanup.',
  send_parent: 'Send a message to the exact live direct parent. Returns PARENT_UNAVAILABLE if that parent is unavailable; never promises offline delivery.',
  read_skill: 'Load a model-invocable skill or its relative reference from the current catalog. Guidance never grants permission.',
  discover_tools: 'Find authorized tool names and descriptions.',
  enable_tools: 'Enable authorized definitions at the next model request.',
  read_context: 'Read a Host reference from offloaded conversation content. IDs are Session-scoped; text uses bounded character offsets and images require current source permission.',
  read_text: 'Read a bounded authorized text slice with file identity and offsets.',
  search_text: 'Search literal text in authorized imports and return bounded excerpts.',
  submit_text_draft: 'Save a plain text reply and end this run.',
  ask_user_question:
    'Ask brief, self-contained questions with distinct stable IDs. Empty selected and no custom means the user skipped: continue without it, do not ask it again or treat it as permission. Pending means unanswered after a timed wait; continue independent work and expect a later user-question-reply. Answers never grant permissions.',
  review: 'Show labeled review text and collect approve or keep-planning through a blocking human question. The decision concerns this text only and never grants operation permissions.',
  delegate_batch: 'Admit isolated child agents and return IDs or per-item errors.',
}
const integer = Type.Integer({ minimum: 0 })
const schemas: Partial<Record<keyof typeof piToolSchemas, import('typebox').TSchema>> = {
  read_context: Type.Union([
    Type.Object({ id: Type.String(), offset: integer, text: Type.String(), total: integer }, exact),
    Type.Object({ id: Type.String(), image: ImageAttachmentRefSchema }, exact),
  ]),
  read_text: Type.Object({ fileId: Type.String(), offset: integer, text: Type.String(), total: integer, next: Type.Union([integer, Type.Null()]) }, exact),
  search_text: Type.Array(Type.Object({ fileId: Type.String(), name: Type.String(), offset: integer, text: Type.String() }, exact)),
  read_skill: Type.Object({ summary: Type.Object({}, { additionalProperties: true }), file: Type.String(), text: Type.String(), references: Type.Array(Type.String()) }, exact),
  discover_tools: Type.Array(Type.Object({}, { additionalProperties: true })),
  enable_tools: Type.Object({ pending: Type.Array(Type.String()), effective: Type.Literal('next_model_request') }, exact),
  submit_text_draft: Type.String(),
  ask_user_question: UserQuestionResultSchema,
  review: ReviewResultSchema,
  delegate_batch: Type.Object({ childIds: Type.Array(Type.String()), rejected: Type.Array(Type.Object({}, { additionalProperties: true })) }, exact),
}
export const renderJson = (_args: unknown, value: JsonValue): ToolContent => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]

export const registerBuiltinTools = (registry: Pick<ToolRegistry, 'register'>): (() => void) => {
  const dispose = (Object.keys(piToolSchemas) as (keyof typeof piToolSchemas)[]).map((name) =>
    registry.register({
      name,
      description: descriptions[name],
      version: '1.0.0',
      parameters: piToolSchemas[name],
      roles: (['main', 'agent', 'browser'] as const).filter(
        (role) =>
          role === 'main' ||
          role === 'agent' ||
          ['read_context', 'read_skill', 'discover_tools', 'enable_tools', 'ask_user_question', 'review'].includes(name) ||
          (roleTools[role] as readonly string[]).includes(name),
      ),
      ...(['read_text', 'search_text'].includes(name) ? { permission: 'file' as const } : {}),
      initial: true,
      ...(['read_text', 'search_text'].includes(name) ? { isConcurrencySafe: (): boolean => true } : {}),
      output: {
        schema: schemas[name] ?? (name in subagentToolSchemas || name in scheduleToolSchemas || name in teamToolSchemas ? JsonValueSchema : Type.Object({}, { additionalProperties: true })),
        render: (args, value) =>
          name === 'read_context' && value && typeof value === 'object' && !Array.isArray(value) && 'image' in value
            ? [{ type: 'image', ref: parseDto(ImageAttachmentRefSchema, value.image) }]
            : renderJson(args, value),
        presentation: (_args, value) => ({ renderer: name === 'read_skill' ? 'general:skill' : 'general:json', data: value }),
      },
      execute: (args, context) => context.builtin(name, args),
    }),
  )
  return (): void => {
    dispose.reverse().forEach((release) => release())
  }
}
