import type { LocalScopeInput } from '@workspace/shared/shell'
import type { ScheduleTask } from '@workspace/shared/schedules'
import type { SessionEntry } from '@workspace/shared/sessions'
import { Button } from '@workspace/ui/components/button'
import { DialogFooter } from '@workspace/ui/components/dialog'
import { FieldGroup } from '@workspace/ui/components/field'
import type { ReactElement } from 'react'
import { ScheduleDeliveryFields, SchedulePolicyFields, SchedulePreviewStatus, ScheduleRuleFields } from './schedule-editor-fields.tsx'
import { useScheduleEditorState, useScheduleSubmission } from './schedule-editor-state.ts'

/** Create or update one schedule from its retained draft and revalidated timing intent. */
export const ScheduleEditor = ({
  scope,
  sessions,
  task,
  groupTasks,
  selected,
  selectedProjectId,
  allowNewSession: allowNewSessionInput,
  done,
  close,
}: {
  scope: LocalScopeInput
  sessions: SessionEntry[]
  task?: ScheduleTask | undefined
  groupTasks?: ScheduleTask[] | undefined
  selected?: string | undefined
  selectedProjectId?: string | undefined
  allowNewSession?: boolean | undefined
  done: () => void
  close: () => void
}): ReactElement => {
  const allowNewSession = allowNewSessionInput === undefined ? true : allowNewSessionInput
  const state = useScheduleEditorState({ scope, sessions, task, groupTasks, selected, selectedProjectId })
  const {
    models,
    projects,
    draft,
    targetKind,
    projectIds,
    sessionId,
    model,
    worktreeEnabled,
    worktreeRepository,
    worktreeFrom,
    worktreeCleanupAfterDays,
    executionPolicy,
    networkAllowlistMode,
    networkAllowlist,
    networkAllowlistError,
    networkAllowlistValue,
    commandCwd,
    commandTimeoutSeconds,
    commandPermissionPreset,
    scriptTimeoutSeconds,
    scriptPermissionPreset,
    title,
    prompt,
    kind,
    seconds,
    zone,
    time,
    at,
    weekdays,
    expression,
    rruleExpression,
    policyJitterSeconds,
    policyExpiresAt,
    policyMaxRuns,
    policyOverlap,
    policyRetryMaxRetries,
    policyRetryBackoffSeconds,
    policy,
    policyError,
    policyChanged,
    preview,
    previewZone,
    intent,
    updateDraft,
  } = state
  const session = sessions.find((entry) => entry.id === sessionId)
  const { busy, error, submit } = useScheduleSubmission({
    scope,
    task,
    targetKind,
    projectIds,
    session,
    sessionId,
    model,
    worktreeEnabled,
    worktreeRepository,
    worktreeFrom,
    worktreeCleanupAfterDays,
    executionPolicy,
    networkAllowlistValue,
    networkAllowlistError,
    commandCwd,
    commandTimeoutSeconds,
    commandPermissionPreset,
    scriptTimeoutSeconds,
    scriptPermissionPreset,
    policy,
    policyChanged,
    policyError,
    intent,
    title,
    prompt,
    draft,
    done,
  })
  const grouped = !!task?.groupId || (targetKind === 'new-session' && projectIds.length > 1)
  const networkAllowlistContext = task?.groupId ? 'group-edit' : grouped ? 'group-create' : 'project'
  const commandTimeoutText = commandTimeoutSeconds.trim()
  const commandTimeout = Number(commandTimeoutText)
  const commandTimeoutInvalid = targetKind === 'command' && (!/^\d+$/.test(commandTimeoutText) || !Number.isInteger(commandTimeout) || commandTimeout < 1 || commandTimeout > 300)
  const commandCwdInvalid = targetKind === 'command' && commandCwd.trim().length > 2048
  const commandHint = commandTimeoutInvalid ? '超时秒数必须为 1-300 的整数。' : commandCwdInvalid ? '工作目录不能超过 2048 个字符。' : ''
  const scriptTimeoutText = scriptTimeoutSeconds.trim()
  const scriptTimeout = Number(scriptTimeoutText)
  const scriptTimeoutInvalid = targetKind === 'script' && (!/^\d+$/.test(scriptTimeoutText) || !Number.isInteger(scriptTimeout) || scriptTimeout < 1 || scriptTimeout > 300)
  const scriptHint = scriptTimeoutInvalid ? '超时秒数必须为 1-300 的整数。' : ''
  const readOnlyWorktreeConflict = targetKind === 'new-session' && !grouped && worktreeEnabled && executionPolicy === 'read-only'
  const cleanupText = worktreeCleanupAfterDays.trim()
  const cleanupDays = Number(cleanupText)
  const cleanupInvalid = cleanupText.length > 0 && (!Number.isInteger(cleanupDays) || cleanupDays < 1 || cleanupDays > 90)
  const worktreeIncomplete = targetKind === 'new-session' && !grouped && worktreeEnabled && (!worktreeRepository.trim() || !worktreeFrom.trim() || cleanupInvalid)
  const worktreeHint = readOnlyWorktreeConflict
    ? '只读执行策略不能使用 Worktree，请清除 Worktree 或更改执行策略。'
    : worktreeIncomplete
      ? cleanupInvalid
        ? 'Worktree 清理天数必须为 1-90 的整数。'
        : '请填写完整的 Worktree 仓库路径与起点。'
      : ''
  const targetIncomplete = targetKind === 'session' ? !session : targetKind === 'command' || targetKind === 'script' ? projectIds.length === 0 : projectIds.length === 0 || !model
  return (
    <form
      className="flex min-w-0 flex-col gap-6"
      onSubmit={(event): void => {
        event.preventDefault()
        void submit()
      }}
    >
      <FieldGroup>
        <ScheduleDeliveryFields
          sessions={sessions}
          sessionId={sessionId}
          targetKind={targetKind}
          projectIds={projectIds}
          model={model}
          projects={projects}
          models={models}
          grouped={grouped}
          worktreeEnabled={worktreeEnabled}
          worktreeRepository={worktreeRepository}
          worktreeFrom={worktreeFrom}
          worktreeCleanupAfterDays={worktreeCleanupAfterDays}
          executionPolicy={executionPolicy}
          networkAllowlistMode={networkAllowlistMode}
          networkAllowlist={networkAllowlist}
          networkAllowlistError={networkAllowlistError}
          networkAllowlistContext={networkAllowlistContext}
          commandCwd={commandCwd}
          commandTimeoutSeconds={commandTimeoutSeconds}
          commandPermissionPreset={commandPermissionPreset}
          scriptTimeoutSeconds={scriptTimeoutSeconds}
          scriptPermissionPreset={scriptPermissionPreset}
          title={title}
          prompt={prompt}
          locked={!!task}
          busy={busy}
          allowNewSession={allowNewSession}
          updateDraft={updateDraft}
        />
        <ScheduleRuleFields
          kind={kind}
          seconds={seconds}
          at={at}
          time={time}
          weekdays={weekdays}
          expression={expression}
          rruleExpression={rruleExpression}
          zone={zone}
          locked={!!task}
          busy={busy}
          updateDraft={updateDraft}
        />
        <SchedulePreviewStatus preview={preview} zone={previewZone} />
        <SchedulePolicyFields
          targetKind={targetKind}
          jitterSeconds={policyJitterSeconds}
          expiresAt={policyExpiresAt}
          maxRuns={policyMaxRuns}
          overlap={policyOverlap}
          retryMaxRetries={policyRetryMaxRetries}
          retryBackoffSeconds={policyRetryBackoffSeconds}
          policyError={policyError}
          busy={busy}
          updateDraft={updateDraft}
        />
        {commandHint ? (
          <p role="alert" className="text-destructive text-sm">
            {commandHint}
          </p>
        ) : null}
        {scriptHint ? (
          <p role="alert" className="text-destructive text-sm">
            {scriptHint}
          </p>
        ) : null}
        {worktreeHint ? (
          <p role="alert" className="text-destructive text-sm">
            {worktreeHint}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
      </FieldGroup>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => {
            draft.reset()
            close()
          }}
        >
          取消
        </Button>
        <Button
          type="submit"
          disabled={
            busy ||
            targetIncomplete ||
            worktreeIncomplete ||
            readOnlyWorktreeConflict ||
            commandTimeoutInvalid ||
            commandCwdInvalid ||
            scriptTimeoutInvalid ||
            !!policyError ||
            !!networkAllowlistError ||
            !title.trim() ||
            !prompt.trim() ||
            !!preview.error
          }
        >
          {busy ? '保存中…' : '保存日程'}
        </Button>
      </DialogFooter>
    </form>
  )
}
