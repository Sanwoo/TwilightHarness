/** Shared PTC host contracts: execution bindings, live environments, evaluations and host context. */
import type { ManagedProcess, ProcessHost } from '../../platform/process/process-host.ts'
import type { WorkspaceFiles } from '../../resources/workspace/workspace-tools.ts'
import type { OperationApprovalScope } from '@workspace/shared/tasks'
import type { PtcRunResult, PtcSettings, RunCodeInput, ToolContent, ProcessPolicy, ProcessResult } from '@workspace/shared/capabilities'
import type { ToolContext } from '../tools/tool-registry.ts'
import type { PtcCompletion, PtcEvaluation } from './ptc-protocol.ts'

/** Bound execution capability for one authorized actor session. */
export interface PtcExecution {
  authorize: (args: RunCodeInput) => Promise<void>
  approval: () => OperationApprovalScope | undefined
  execute: (args: RunCodeInput, context: ToolContext) => Promise<PtcRunResult>
}

/** Profile-local PTC host managing bound executions and live actor environments. */
export interface PtcHost {
  bind: (input: PtcBindingInput) => PtcExecution
  invalidate: (filter?: { projectId?: string; sessionId?: string }) => Promise<void>
  /** Whether this project currently owns an active evaluation or pending PTC cleanup. */
  isActive?: ((projectId: string) => boolean) | undefined
  close: () => Promise<void>
}

/** Actor identity, authority and lifecycle inputs captured when a PTC execution is bound. */
export interface PtcBindingInput {
  projectId: string
  taskId: string
  sessionId: string
  signal: AbortSignal
  authorized: () => boolean
  authority: () => string
  tools: readonly string[]
}

/** Mutable per-binding configuration established by authorize and rechecked by guard. */
export interface PtcBindingState {
  input: PtcBindingInput
  config: PtcSettings
  launch?: { cwd: string; policy: ProcessPolicy } | undefined
  standing?: { cwd: string; policy: ProcessPolicy } | undefined
  authority?: string | undefined
  temporary: boolean
  justification: string
  guard: () => void
}

/** Live RPC evaluation state inside one environment process. */
export interface Evaluation {
  data: PtcEvaluation
  signal: AbortSignal
  guard: () => void
  context: ToolContext
  dispatched: boolean
  settled: boolean
  completed?: boolean | undefined
  logs: string[]
  bytes: number
  content: ToolContent
  calls: PtcRunResult['toolCalls']
  transfer?: { id: string; buffer: Buffer; offset: number } | undefined
  admit: (text: string, truncated: boolean) => void
  finish: (completion: Omit<PtcCompletion, 'token'>, discard?: boolean) => void
}

/** Reused managed Node environment owned by one actor session. */
export interface Environment {
  projectId: string
  sessionId: string
  key: string
  abort: AbortController
  busy: boolean
  closing: boolean
  handle?: ManagedProcess | undefined
  starting?: Promise<void> | undefined
  cleanup?: Promise<void> | undefined
  active?: Evaluation | undefined
  next?: ((data: PtcEvaluation | null) => void) | undefined
  exit?: ProcessResult | undefined
  sandbox?: PtcRunResult['sandbox'] | undefined
}

/** Explicit host dependencies shared by PTC binding, evaluation and broker helpers. */
export interface PtcHostContext {
  processes: Pick<ProcessHost, 'startNode' | 'support'>
  workspace: Pick<WorkspaceFiles, 'processPolicy'>
  settings: () => PtcSettings
  owners: Map<string, Environment>
  environments: Set<Environment>
  isClosed: () => boolean
}

/** Completion payload without the per-evaluation token. */
export type PtcCompletionPayload = Omit<PtcCompletion, 'token'>

/** Mutable execution runtime shared with evaluation finish and abort callbacks. */
export interface PtcEvaluationRuntime {
  deadline: AbortController
  discard: boolean
  timer?: ReturnType<typeof setTimeout> | undefined
  onAbort?: (() => void) | undefined
  finishResult: (completion: PtcCompletionPayload) => void
}
