import { useState, type ReactElement } from 'react'
import { settleAsync } from '../../app/async-result.ts'
import type { ApprovalPolicyFact, OperationApproval } from '@workspace/shared/tasks'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { refreshWorkbench } from '../workbench-state.ts'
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
  const [error, setError] = useState('')
  const policy = policies.findLast((row) => row.sessionId === conversationId)
  const pending = approvals.filter((row) => !row.decision)
  const history = approvals.filter((row) => !!row.decision)
  const submit = async (operation: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    setError('')
    const outcome = await settleAsync(async () => {
      await operation()
      await refreshWorkbench(scope)
    })
    if (!outcome.ok) setError('审批策略变更未确认，请刷新后核对当前策略。')
    setBusy(false)
  }
  if (!policy && !approvals.length) return null
  return (
    <section className="operation-approvals" aria-label="操作权限审批">
      {policy ? (
        <ApprovalPolicyField
          policy={policy}
          disabled={disabled}
          busy={busy}
          onChange={(value): void => {
            void submit(() =>
              desktopClient.setApprovalPolicy({ ...scope, projectId, conversationId, sessionId: policy.sessionId, expectedPolicyId: policy.id, policy: value === 'never' ? 'never' : 'ask' }),
            )
          }}
        />
      ) : null}
      {pending.map((approval) => (
        <ApprovalCard key={approval.id} approval={approval} />
      ))}
      {history.length ? <ApprovalHistory history={history} /> : null}
      {policies.length ? <ApprovalPolicyHistory policies={policies} /> : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  )
}
