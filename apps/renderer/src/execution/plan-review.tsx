import { useState, type ReactElement } from 'react'
import { questionAnswerSkipped, type TaskCommand, type UserQuestionState } from '@workspace/contracts'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Textarea } from '@workspace/ui/components/textarea'
import { SafeMarkdown } from '../markdown/safe-markdown.tsx'

/** Each explicit decision uses the original B08 review identity and exact stored Markdown. */
export const PlanReview = ({ question, disabled, send }: { question: UserQuestionState; disabled: boolean; send: (action: TaskCommand['action']) => Promise<void> }): ReactElement => {
  const [feedback, setFeedback] = useState('')
  const active = question.status === 'open'
  const item = question.questions[0]!
  const answer = question.answer?.answers[0]
  const decide = (decision: 'approve' | 'keep-planning' | 'skipped'): void => {
    void send({
      kind: 'submit_form',
      task: question.taskId,
      version: question.version,
      form: question.questionId,
      sessionId: question.sessionId,
      values: {
        answers: [
          {
            id: item.id,
            selected: decision === 'skipped' || (decision === 'keep-planning' && feedback.trim()) ? [] : [decision],
            ...(decision === 'keep-planning' && feedback.trim() ? { custom: feedback } : {}),
          },
        ],
      },
    })
  }
  return (
    <section className="parameter-form" aria-label="计划评审">
      <p role="status">
        {active
          ? '计划等待评审'
          : question.status === 'skipped'
            ? '评审已关闭，等待后续输入'
            : answer && !questionAnswerSkipped(answer)
              ? answer.selected[0] === 'approve'
                ? '已批准 · 从下一步退出规划'
                : '继续规划'
              : '评审已失效，请重新提交计划'}
      </p>
      <SafeMarkdown text={item.detail ?? ''} />
      <details>
        <summary>查看计划原文</summary>
        <pre className="break-words whitespace-pre-wrap">{item.detail}</pre>
      </details>
      {active ? (
        <>
          <Field>
            <FieldLabel htmlFor={`plan-feedback-${question.questionId}`}>反馈（可选）</FieldLabel>
            <Textarea id={`plan-feedback-${question.questionId}`} maxLength={2000} disabled={disabled} value={feedback} onChange={(event): void => setFeedback(event.target.value)} />
          </Field>
          <p>批准后从下一步执行；具体操作仍遵循现有权限与审批。</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={disabled || !!feedback.trim()} onClick={(): void => decide('approve')}>
              Approve
            </Button>
            <Button type="button" variant="outline" disabled={disabled} onClick={(): void => decide('keep-planning')}>
              Keep planning
            </Button>
            <Button type="button" variant="ghost" disabled={disabled} onClick={(): void => decide('skipped')}>
              关闭评审
            </Button>
          </div>
        </>
      ) : answer?.custom ? (
        <p>反馈：{answer.custom}</p>
      ) : null}
    </section>
  )
}
