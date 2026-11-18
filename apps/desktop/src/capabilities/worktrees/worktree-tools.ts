import type { CreateWorktree, WorktreeToolName } from '@workspace/shared'
import { WorktreeBindingSchema, worktreeToolSchemas } from '@workspace/shared/sessions'
import { ToolExecutionError, type ToolRegistry } from '../../execution/tools/tool-registry.ts'
import type { Worktrees } from './worktree-service.ts'

export interface WorktreeExecution {
  authorize: (name: WorktreeToolName, args: unknown) => Promise<void>
  approval: () => Awaited<ReturnType<Worktrees['prepare']>>['approval']
  execute: () => ReturnType<Awaited<ReturnType<Worktrees['prepare']>>['execute']>
}
export const bindWorktree = (service: Worktrees, taskId: string, signal: AbortSignal): WorktreeExecution => {
  let plan: Awaited<ReturnType<Worktrees['prepare']>>
  return {
    authorize: async (name, args) => {
      plan = await service.prepare(taskId, name === 'create_worktree' ? (args as CreateWorktree) : name === 'restore_worktree' ? 'restore' : 'enter', signal)
    },
    approval: () => plan.approval,
    execute: () => plan.execute(),
  }
}
export const registerWorktreeTools = (registry: Pick<ToolRegistry, 'register'>): (() => void) => {
  const releases = (Object.keys(worktreeToolSchemas) as WorktreeToolName[]).map((name) =>
    registry.register({
      name,
      version: '1.0.0',
      parameters: worktreeToolSchemas[name],
      roles: ['main'],
      permission: 'file',
      initial: false,
      description:
        name === 'create_worktree'
          ? 'Explicitly create and enter a retained Git worktree from a local commit. repository must be an authorized existing repository; from selects a local revision; name is optional. Returns actual path/branch/baseCommit. Never copies uncommitted files or widens permissions.'
          : name === 'restore_worktree'
            ? 'Explicitly restore this Session missing worktree. Existing directories fail; uncommitted files cannot be recovered. Does not change cwd or replay inputs.'
            : 'Enter this Session recorded worktree after verifying its Git identity. Does not expand permissions.',
      authorize: (args, context) => {
        if (!context.worktree) throw new ToolExecutionError('WORKTREE_UNAVAILABLE', 'Worktree service is unavailable')
        return context.worktree.authorize(name, args)
      },
      approval: (_args, context) => context.worktree!.approval(),
      output: { schema: WorktreeBindingSchema, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }], presentation: (_args, value) => ({ renderer: 'general:json', data: value }) },
      execute: (_args, context) => context.worktree!.execute(),
    }),
  )
  return () => releases.reverse().forEach((release) => release())
}
