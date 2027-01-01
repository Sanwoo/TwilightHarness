import type { ReactElement } from 'react'
import { type TaskCommand, type UserQuestionAnswer, type UserQuestionItem, type UserQuestionState, questionAnswerSkipped } from '@workspace/shared/tasks'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Textarea } from '@workspace/ui/components/textarea'
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceIcon, TraceLine, TraceStatus, TraceTitle, type TraceStatusKind } from '@workspace/ui/components/trace'
import { ChevronDown } from 'lucide-react'
import { SafeMarkdown } from '../markdown/safe-markdown.tsx'
import { HighlightedCodeBlock } from '../markdown/code-block-view.tsx'
import { createSessionDraft } from '../../app/session-draft.ts'
import { useLocalView } from '../../app/local-state.ts'

const planDrafts = createSessionDraft<{ feedback: string }>()

const planStatus = (question: UserQuestionState, answer: UserQuestionAnswer['answers'][number] | undefined): { kind: TraceStatusKind; text: string } => {
  if (question.status === 'open') return { kind: 'pending', text: '计划等待评审' }
  if (question.status === 'skipped') return { kind: 'cancelled', text: '评审已关闭，等待后续输入' }
  if (answer && !questionAnswerSkipped(answer)) {
    return answer.selected[0] === 'approve' ? { kind: 'success', text: '已批准 · 从下一步退出规划' } : { kind: 'success', text: '已选择继续规划' }
  }
  return { kind: 'error', text: '评审已失效，请重新提交计划' }
}

const planDecision = (question: UserQuestionState, itemId: string, feedback: string, decision: 'approve' | 'keep-planning' | 'skipped'): TaskCommand['action'] => ({
  kind: 'submit_form',
  task: question.taskId,
  version: question.version,
  form: question.questionId,
  sessionId: question.sessionId,
  values: {
    answers: [
      {
        id: itemId,
        selected: decision === 'skipped' || (decision === 'keep-planning' && feedback.trim()) ? [] : [decision],
        ...(decision === 'keep-planning' && feedback.trim() ? { custom: feedback } : {}),
      },
    ],
  },
})

const PlanReviewTrace = ({ item, status }: { item: UserQuestionItem; status: { kind: TraceStatusKind; text: string } }): ReactElement => (
  <Trace>
    <TraceLine status={status.kind}>
      <TraceIcon status={status.kind} />
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="execution-step-title">
          <TraceTitle>计划评审</TraceTitle>
          <TraceStatus status={status.kind} role="status">
            {status.text}
          </TraceStatus>
        </div>
        <SafeMarkdown text={item.detail ?? ''} />
        <TraceCollapsible className="group/trace">
          <TraceCollapsibleTrigger>
            <span>查看计划原文</span>
            <ChevronDown aria-hidden="true" className="disclosure-chevron group-data-[state=open]/trace:rotate-180" />
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            <div className="plan-review-raw">
              <HighlightedCodeBlock source={item.detail ?? ''} language="text" ariaLabel="计划原文" highlight={false} showHeader={false} copyable={false} wrapable={false} />
            </div>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </div>
    </TraceLine>
  </Trace>
)

/** Each explicit decision uses the original B08 review identity and exact stored Markdown. */
export const PlanReview = ({ question, disabled, send }: { question: UserQuestionState; disabled: boolean; send: (action: TaskCommand['action']) => Promise<boolean> }): ReactElement => {
  const scope = useLocalView((state) => state.snapshot)
  const draft = planDrafts.useDraft(scope, JSON.stringify([question.sessionId, question.taskId, question.version, question.questionId]), { feedback: '' })
  const { feedback } = draft.value
  const active = question.status === 'open'
  const item = question.questions[0]!
  const answer = question.answer?.answers[0]
  const status = planStatus(question, answer)
  const decide = (decision: 'approve' | 'keep-planning' | 'skipped'): void => {
    void send(planDecision(question, item.id, feedback, decision)).then((accepted): void => {
      if (accepted) draft.reset(draft.value)
    })
  }
  return (
    <section className="parameter-form" aria-label="计划评审">
      <PlanReviewTrace item={item} status={status} />
      {active ? (
        <>
          <Field>
            <FieldLabel htmlFor={`plan-feedback-${question.questionId}`}>反馈（可选）</FieldLabel>
            <Textarea id={`plan-feedback-${question.questionId}`} maxLength={2000} disabled={disabled} value={feedback} onChange={(event): void => draft.change({ feedback: event.target.value })} />
          </Field>
          <p>批准后从下一步执行；具体操作仍遵循现有权限与审批。</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={disabled || !!feedback.trim()} onClick={(): void => decide('approve')}>
              批准计划
            </Button>
            <Button type="button" variant="outline" disabled={disabled} onClick={(): void => decide('keep-planning')}>
              继续规划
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
