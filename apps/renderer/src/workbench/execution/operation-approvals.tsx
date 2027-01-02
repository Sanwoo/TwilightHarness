import { useState, type ReactElement } from 'react'
import { toast } from 'sonner'
import { settleAsync } from '../../app/async-result.ts'
import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { networkAllowlistModeLabels, parseNetworkAllowlistDraft, type NetworkAllowlistMode } from '../../app/network-allowlist.ts'
import type { ApprovalPolicyFact, OperationApproval } from '@workspace/shared/tasks'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Textarea } from '@workspace/ui/components/textarea'
import { refreshWorkbench, useWorkbench } from '../workbench-state.ts'
import { desktopClient } from '../../app/clients/sessions.ts'
import { CodeBlock, CodeBlockContent } from '@workspace/ui/components/code-block'
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceStatus,
  TraceTitle,
  type TraceStatusKind,
} from '@workspace/ui/components/trace'
import { ChevronDown } from 'lucide-react'

const outcomeLabels = { 'allowed-once': '已允许一次', rejected: '已拒绝', cancelled: '已取消', unavailable: '审批通道不可用' } as const
const policyOptions = [
  { value: 'ask', label: '需要时询问' },
  { value: 'never', label: '不询问，拒绝审批请求' },
]

const approvalStatus = (approval: OperationApproval): { kind: TraceStatusKind; text: string } => {
  if (!approval.decision) return { kind: 'pending', text: '等待主进程安全确认窗口中的真人确认' }
  switch (approval.decision.outcome) {
    case 'allowed-once':
      return { kind: 'success', text: outcomeLabels['allowed-once'] }
    case 'cancelled':
      return { kind: 'cancelled', text: outcomeLabels.cancelled }
    case 'rejected':
    case 'unavailable':
      return { kind: 'error', text: outcomeLabels[approval.decision.outcome] }
  }
}

const JsonPreview = ({ value, ariaLabel, className }: { value: unknown; ariaLabel: string; className?: string }): ReactElement => (
  <CodeBlock>
    <CodeBlockContent aria-label={ariaLabel} wrap className={className}>
      {JSON.stringify(value, null, 2)}
    </CodeBlockContent>
  </CodeBlock>
)

const ApprovalDetails = ({ approval }: { approval: OperationApproval }): ReactElement => (
  <>
    {approval.request.execution ? (
      <TraceCollapsible defaultOpen className="group/trace">
        <TraceCollapsibleTrigger>
          <span>准确命令与沙箱策略</span>
          <ChevronDown aria-hidden="true" className="disclosure-chevron group-data-[state=open]/trace:rotate-180" />
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="mt-3">
          <JsonPreview value={approval.request.execution} ariaLabel="命令与沙箱策略 JSON" className="break-all whitespace-pre-wrap" />
        </TraceCollapsibleContent>
      </TraceCollapsible>
    ) : null}
    <TraceCollapsible className="group/trace">
      <TraceCollapsibleTrigger>
        <span>调用归属与参数</span>
        <ChevronDown aria-hidden="true" className="disclosure-chevron group-data-[state=open]/trace:rotate-180" />
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="mt-3 flex flex-col gap-2">
        <p>
          任务 {approval.taskId} v{approval.taskVersion} · 代理 {approval.actorId} · 尝试 {approval.attempt}
        </p>
        <p>
          Turn {approval.turnId} · Step {approval.stepId}
        </p>
        <JsonPreview value={approval.arguments} ariaLabel="调用参数 JSON" />
      </TraceCollapsibleContent>
    </TraceCollapsible>
  </>
)

/** Renderer displays approval state only; decisions require main-owned trusted confirmation. */
const ApprovalCard = ({ approval }: { approval: OperationApproval }): ReactElement => {
  const status = approvalStatus(approval)
  return (
    <article className="operation-approval-card" aria-label={`操作审批：${approval.request.operation}`}>
      <Trace>
        <TraceLine status={status.kind}>
          <TraceIcon status={status.kind} />
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <div className="execution-step-title">
              <h4 className="m-0">
                <TraceTitle>{approval.request.operation}</TraceTitle>
              </h4>
              <TraceStatus status={status.kind} role="status">
                {status.text}
              </TraceStatus>
            </div>
            <dl>
              <dt>目标资源</dt>
              <dd>{approval.request.target}</dd>
              <dt>请求范围</dt>
              <dd>{approval.request.scope}</dd>
              <dt>所需权限</dt>
              <dd>{approval.request.permissions.join('、')}</dd>
              <dt>原因</dt>
              <dd>{approval.request.reason}</dd>
            </dl>
            <TraceDescription className="operation-approval-attribution">
              工具 {approval.toolName} · 调用 {approval.callId} · Session {approval.sessionId.slice(0, 8)}
              {approval.decision ? ` · ${new Date(approval.decision.decidedAt).toLocaleString()}` : ''}
            </TraceDescription>
            <ApprovalDetails approval={approval} />
          </div>
        </TraceLine>
      </Trace>
    </article>
  )
}

const ApprovalPolicyField = ({ policy, disabled, busy, onChange }: { policy: ApprovalPolicyFact; disabled: boolean; busy: boolean; onChange: (value: string) => void }): ReactElement => (
  <Field orientation="horizontal" className="flex-wrap">
    <FieldLabel htmlFor="session-approval-policy">会话审批策略</FieldLabel>
    <SelectControl id="session-approval-policy" triggerClassName="w-auto" triggerSize="sm" value={policy.policy} disabled={disabled || busy} options={policyOptions} onValueChange={onChange} />
  </Field>
)

const ApprovalNetworkAllowlistField = ({
  mode,
  text,
  error,
  disabled,
  busy,
  onModeChange,
  onTextChange,
  onSave,
}: {
  mode: NetworkAllowlistMode
  text: string
  error: string
  disabled: boolean
  busy: boolean
  onModeChange: (value: string) => void
  onTextChange: (value: string) => void
  onSave: () => void
}): ReactElement => {
  const hintId = 'session-network-allowlist-hint'
  const errorId = 'session-network-allowlist-error'
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Field orientation="horizontal" className="flex-wrap">
        <FieldLabel htmlFor="session-network-allowlist-mode">网络白名单</FieldLabel>
        <SelectControl
          id="session-network-allowlist-mode"
          triggerClassName="w-auto"
          triggerSize="sm"
          value={mode}
          disabled={disabled || busy}
          options={(Object.keys(networkAllowlistModeLabels) as NetworkAllowlistMode[]).map((value) => ({ value, label: networkAllowlistModeLabels[value] }))}
          onValueChange={onModeChange}
        />
      </Field>
      {mode === 'custom' ? (
        <>
          <FieldLabel htmlFor="session-network-allowlist">自定义网络白名单</FieldLabel>
          <Textarea
            id="session-network-allowlist"
            rows={2}
            value={text}
            disabled={disabled || busy}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${hintId} ${errorId}` : hintId}
            placeholder="每行一个域名，支持 *.example.com 和 host:port"
            onChange={(event): void => onTextChange(event.target.value)}
          />
          <p id={hintId} className="text-muted-foreground text-xs">
            每行一个域名，支持 *.example.com 和 host:port；留空表示拒绝全部网络。
          </p>
        </>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end">
        <Button type="button" size="sm" variant="outline" disabled={disabled || busy} aria-busy={busy} onClick={onSave}>
          {busy ? '保存中…' : '保存网络白名单'}
        </Button>
      </div>
    </div>
  )
}

const ApprovalHistory = ({ history }: { history: OperationApproval[] }): ReactElement => (
  <TraceCollapsible className="group/trace">
    <TraceCollapsibleTrigger>
      <span>审批历史（最近 {history.length} 项）</span>
      <ChevronDown aria-hidden="true" className="disclosure-chevron group-data-[state=open]/trace:rotate-180" />
    </TraceCollapsibleTrigger>
    <TraceCollapsibleContent className="mt-3 flex flex-col gap-3">
      {history.toReversed().map((approval) => (
        <ApprovalCard key={approval.id} approval={approval} />
      ))}
    </TraceCollapsibleContent>
  </TraceCollapsible>
)

const ApprovalPolicyHistory = ({ policies }: { policies: ApprovalPolicyFact[] }): ReactElement => (
  <TraceCollapsible className="group/trace">
    <TraceCollapsibleTrigger>
      <span>审批策略记录</span>
      <ChevronDown aria-hidden="true" className="disclosure-chevron group-data-[state=open]/trace:rotate-180" />
    </TraceCollapsibleTrigger>
    <TraceCollapsibleContent className="mt-3">
      <ul>
        {policies.map((row) => (
          <li key={row.id}>
            Session {row.sessionId.slice(0, 8)} · {row.preset} · {row.policy} · {row.source === 'user' ? '用户变更' : row.source === 'delegation' ? '委派策略' : 'Profile 默认值'} ·{' '}
            {new Date(row.at).toLocaleString()}
          </li>
        ))}
      </ul>
    </TraceCollapsibleContent>
  </TraceCollapsible>
)

/** The panel renders approval state and safe policy changes; decisions stay in main-owned trusted confirmation. */
export const OperationApprovalPanel = ({
  scope,
  projectId,
  conversationId,
  approvals,
  policies,
  disabled,
}: {
  scope: LocalScopeInput
  projectId: string
  conversationId: string
  approvals: OperationApproval[]
  policies: ApprovalPolicyFact[]
  disabled: boolean
}): ReactElement | null => {
  const [busy, setBusy] = useState(false)
  const policy = policies.findLast((row) => row.sessionId === conversationId)
  const [pendingFact, setPendingFact] = useState<{ conversationId: string; parentId: string; parentAt: number; fact: ApprovalPolicyFact } | null>(null)
  const effectivePolicy =
    pendingFact && pendingFact.conversationId === conversationId && policy !== undefined && policy.id === pendingFact.parentId && policy.at === pendingFact.parentAt ? pendingFact.fact : policy
  const policyId = effectivePolicy?.id ?? ''
  const hasCustomAllowlist = effectivePolicy?.networkAllowlist !== undefined
  const savedNetworkText = effectivePolicy?.networkAllowlist?.join('\n') ?? ''
  const savedMode: NetworkAllowlistMode = hasCustomAllowlist ? 'custom' : 'inherit'
  const draftKey = `${policyId}\u0000${effectivePolicy?.at ?? ''}\u0000${savedMode}\u0000${savedNetworkText}`
  const [draft, setDraft] = useState((): { key: string; mode: NetworkAllowlistMode; text: string; error: string } => ({
    key: draftKey,
    mode: savedMode,
    text: savedNetworkText,
    error: '',
  }))
  const networkMode = draft.key === draftKey ? draft.mode : savedMode
  const networkText = draft.key === draftKey ? draft.text : savedNetworkText
  const networkError = draft.key === draftKey ? draft.error : ''
  const updateDraft = (change: { mode?: NetworkAllowlistMode; text?: string; error?: string }): void =>
    setDraft((state) => ({
      key: draftKey,
      mode: state.key === draftKey ? state.mode : savedMode,
      text: state.key === draftKey ? state.text : savedNetworkText,
      error: state.key === draftKey ? state.error : '',
      ...change,
    }))
  const pending = approvals.filter((row) => !row.decision)
  const history = approvals.filter((row) => !!row.decision)
  const rememberFact = (fact: ApprovalPolicyFact): void => {
    if (!policy) return
    setPendingFact({ conversationId, parentId: policy.id, parentAt: policy.at, fact })
  }
  const submit = async (operation: () => Promise<unknown>, failure: { id: string; prefix: string } = { id: 'operation-approval-policy', prefix: '审批策略未更新' }): Promise<void> => {
    setBusy(true)
    const outcome = await settleAsync(operation)
    if (!outcome.ok) {
      toast.error(`${failure.prefix}：${ipcErrorMessage(outcome.error, '请刷新后核对当前策略。')}`, { id: failure.id })
      setBusy(false)
      return
    }
    const refreshOutcome = await settleAsync(async () => {
      await refreshWorkbench(scope)
      const refreshError = useWorkbench.getState().error
      if (refreshError) throw new Error(refreshError)
    })
    if (!refreshOutcome.ok) toast.error(`工作区刷新失败：${ipcErrorMessage(refreshOutcome.error, '请刷新后核对当前策略。')}`, { id: failure.id })
    setBusy(false)
  }
  const saveNetworkAllowlist = (): void => {
    if (!effectivePolicy || disabled || busy) return
    const basePolicy = effectivePolicy
    const parsed = parseNetworkAllowlistDraft(networkMode, networkText)
    if (parsed.error) {
      updateDraft({ error: parsed.error })
      return
    }
    updateDraft({ error: '' })
    void submit(
      async () => {
        const fact = await desktopClient.setApprovalPolicy({
          ...scope,
          projectId,
          conversationId,
          sessionId: basePolicy.sessionId,
          expectedPolicyId: basePolicy.id,
          policy: basePolicy.policy,
          ...(parsed.allowlist !== undefined ? { networkAllowlist: parsed.allowlist } : { clearNetworkAllowlist: true }),
        })
        rememberFact(fact)
        const nextMode: NetworkAllowlistMode = fact.networkAllowlist !== undefined ? 'custom' : 'inherit'
        const nextText = fact.networkAllowlist?.join('\n') ?? ''
        setDraft({ key: `${fact.id}\u0000${fact.at}\u0000${nextMode}\u0000${nextText}`, mode: nextMode, text: nextText, error: '' })
      },
      { id: 'operation-approval-network', prefix: '网络白名单未更新' },
    )
  }
  if (!effectivePolicy && !approvals.length) return null
  return (
    <section className="operation-approvals" aria-label="操作权限审批">
      {effectivePolicy ? (
        <>
          <ApprovalPolicyField
            policy={effectivePolicy}
            disabled={disabled}
            busy={busy}
            onChange={(value): void => {
              const basePolicy = effectivePolicy
              void submit(async () => {
                const fact = await desktopClient.setApprovalPolicy({
                  ...scope,
                  projectId,
                  conversationId,
                  sessionId: basePolicy.sessionId,
                  expectedPolicyId: basePolicy.id,
                  policy: value === 'never' ? 'never' : 'ask',
                })
                rememberFact(fact)
              })
            }}
          />
          <ApprovalNetworkAllowlistField
            mode={networkMode}
            text={networkText}
            error={networkError}
            disabled={disabled}
            busy={busy}
            onModeChange={(value): void => updateDraft({ mode: value === 'custom' ? 'custom' : 'inherit', error: '' })}
            onTextChange={(value): void => updateDraft({ text: value, error: '' })}
            onSave={saveNetworkAllowlist}
          />
        </>
      ) : null}
      {pending.map((approval) => (
        <ApprovalCard key={approval.id} approval={approval} />
      ))}
      {history.length ? <ApprovalHistory history={history} /> : null}
      {policies.length ? <ApprovalPolicyHistory policies={policies} /> : null}
    </section>
  )
}
