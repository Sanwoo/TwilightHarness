import { useState, type ReactElement } from 'react'
import type { ApprovalPolicyFact, OperationApproval } from '@workspace/shared/tasks'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { refreshWorkbench } from '../workbench-state.ts'
import { desktopClient } from '../../app/clients/sessions.ts'

const outcomeLabels = { 'allowed-once': '已允许一次', rejected: '已拒绝', cancelled: '已取消', unavailable: '审批通道不可用' } as const

/** Renderer displays approval state only; decisions require main-owned trusted confirmation. */
const ApprovalCard = ({ approval }: { approval: OperationApproval }): ReactElement => (
  <article className="operation-approval-card" aria-label={`操作审批：${approval.request.operation}`}>
    <h4>{approval.request.operation}</h4>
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
    {approval.request.execution ? (
      <details open>
        <summary>准确命令与沙箱策略</summary>
        <pre className="break-all whitespace-pre-wrap">{JSON.stringify(approval.request.execution, null, 2)}</pre>
      </details>
    ) : null}
    <p role="status">{approval.decision ? outcomeLabels[approval.decision.outcome] : '等待主进程安全确认窗口中的真人确认'}</p>
    <p className="operation-approval-attribution">
      工具 {approval.toolName} · 调用 {approval.callId} · Session {approval.sessionId.slice(0, 8)}
      {approval.decision ? ` · ${new Date(approval.decision.decidedAt).toLocaleString()}` : ''}
    </p>
    <details>
      <summary>调用归属与参数</summary>
      <p>
        任务 {approval.taskId} v{approval.taskVersion} · 代理 {approval.actorId} · 尝试 {approval.attempt}
      </p>
      <p>
        Turn {approval.turnId} · Step {approval.stepId}
      </p>
      <pre>{JSON.stringify(approval.arguments, null, 2)}</pre>
    </details>
  </article>
)

const ApprovalPolicyField = ({ policy, disabled, busy, onChange }: { policy: ApprovalPolicyFact; disabled: boolean; busy: boolean; onChange: (value: string) => void }): ReactElement => (
  <Field orientation="horizontal" className="flex-wrap">
    <FieldLabel htmlFor="session-approval-policy">会话审批策略</FieldLabel>
    <Select value={policy.policy} disabled={disabled || busy} onValueChange={(value): void => onChange(value)}>
      <SelectTrigger id="session-approval-policy" className="w-auto" size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectItem value="ask">需要时询问</SelectItem>
          <SelectItem value="never">不询问，拒绝审批请求</SelectItem>
        </SelectGroup>
      </SelectContent>
    </Select>
  </Field>
)

const ApprovalHistory = ({ history }: { history: OperationApproval[] }): ReactElement => (
  <details>
    <summary>审批历史（最近 {history.length} 项）</summary>
    {history.toReversed().map((approval) => (
      <ApprovalCard key={approval.id} approval={approval} />
    ))}
  </details>
)

const ApprovalPolicyHistory = ({ policies }: { policies: ApprovalPolicyFact[] }): ReactElement => (
  <details>
    <summary>审批策略记录</summary>
    <ul>
      {policies.map((row) => (
        <li key={row.id}>
          Session {row.sessionId.slice(0, 8)} · {row.preset} · {row.policy} · {row.source === 'user' ? '用户变更' : row.source === 'delegation' ? '委派策略' : 'Profile 默认值'} ·{' '}
          {new Date(row.at).toLocaleString()}
        </li>
      ))}
    </ul>
  </details>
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
    try {
      await operation()
      await refreshWorkbench(scope)
    } catch {
      setError('审批策略变更未确认，请刷新后核对当前策略。')
    } finally {
      setBusy(false)
    }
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
