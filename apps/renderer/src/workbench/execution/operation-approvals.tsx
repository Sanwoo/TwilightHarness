import { useState, type ReactElement } from 'react'
import type { ApprovalPolicyFact, LocalScopeInput, OperationApproval } from '@workspace/shared'
import { Button } from '@workspace/ui/components/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { refreshWorkbench } from '../workbench-state.ts'

const outcomeLabels = { 'allowed-once': '已允许一次', rejected: '已拒绝', cancelled: '已取消', unavailable: '审批通道不可用' } as const

const ApprovalCard = ({ approval, disabled, decide }: { approval: OperationApproval; disabled: boolean; decide: (outcome: 'allowed-once' | 'rejected' | 'cancelled') => void }): ReactElement => (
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
    <p role="status">{approval.decision ? outcomeLabels[approval.decision.outcome] : '等待操作审批'}</p>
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
    {!approval.decision ? (
      <div className="flex flex-wrap gap-2">
        <Button disabled={disabled} onClick={(): void => decide('allowed-once')}>
          允许本次操作
        </Button>
        <Button disabled={disabled} variant="outline" onClick={(): void => decide('rejected')}>
          拒绝操作
        </Button>
        <Button disabled={disabled} variant="ghost" onClick={(): void => decide('cancelled')}>
          取消审批
        </Button>
      </div>
    ) : null}
  </article>
)

/** Permission decisions use their own exact IPC DTO, independently of answers and text reviews. */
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
      setError('审批操作未确认，请刷新后核对请求是否已结束。')
    } finally {
      setBusy(false)
    }
  }
  if (!policy && !approvals.length) return null
  return (
    <section className="operation-approvals" aria-label="操作权限审批">
      {policy ? (
        <Field orientation="horizontal" className="flex-wrap">
          <FieldLabel htmlFor="session-approval-policy">会话审批策略</FieldLabel>
          <Select
            value={policy.policy}
            disabled={disabled || busy}
            onValueChange={(value): void => {
              void submit(() =>
                window.harness!.setApprovalPolicy({ ...scope, projectId, conversationId, sessionId: policy.sessionId, expectedPolicyId: policy.id, policy: value === 'never' ? 'never' : 'ask' }),
              )
            }}
          >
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
      ) : null}
      {pending.map((approval) => (
        <ApprovalCard
          key={approval.id}
          approval={approval}
          disabled={disabled || busy}
          decide={(outcome): void => {
            void submit(() =>
              window.harness!.decideOperationApproval({
                ...scope,
                kind: 'operation-approval-decision',
                projectId,
                conversationId,
                requestId: approval.id,
                sessionId: approval.sessionId,
                taskId: approval.taskId,
                taskVersion: approval.taskVersion,
                actorId: approval.actorId,
                attempt: approval.attempt,
                turnId: approval.turnId,
                stepId: approval.stepId,
                callId: approval.callId,
                toolId: approval.toolId,
                bindingHash: approval.bindingHash,
                outcome,
              }),
            )
          }}
        />
      ))}
      {history.length ? (
        <details>
          <summary>审批历史（最近 {history.length} 项）</summary>
          {history.toReversed().map((approval) => (
            <ApprovalCard key={approval.id} approval={approval} disabled decide={(): void => {}} />
          ))}
        </details>
      ) : null}
      {policies.length ? (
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
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  )
}
