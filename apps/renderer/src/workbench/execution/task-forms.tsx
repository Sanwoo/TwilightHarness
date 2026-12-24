import type { ReactElement } from 'react'
import { type TaskCommand, type UserQuestionState, type UserQuestionAnswer } from '@workspace/shared/tasks'
import { PlanReview } from './plan-review.tsx'
import { createSessionDraft } from '../../app/session-draft.ts'
import { useLocalView } from '../../app/local-state.ts'
import { Disclosure } from '@workspace/ui/composites/disclosure'
import { QuestionForm } from './task-question-form.tsx'

const questionDrafts = createSessionDraft<{ answers: UserQuestionAnswer['answers'] }>()

export const ParameterAnswer = (props: { question: UserQuestionState; disabled: boolean; send: (action: TaskCommand['action']) => Promise<boolean> }): ReactElement =>
  props.question.tool === 'exit_plan_mode' ? <PlanReview {...props} /> : <QuestionAnswer {...props} />

/** A selection is only a draft. The complete batch becomes a decision after explicit submission to the Host. */
const QuestionAnswer = ({ question, disabled, send }: { question: UserQuestionState; disabled: boolean; send: (action: TaskCommand['action']) => Promise<boolean> }): ReactElement => {
  const scope = useLocalView((state) => state.snapshot)
  const draft = questionDrafts.useDraft(scope, JSON.stringify([question.sessionId, question.taskId, question.version, question.questionId]), {
    answers: question.questions.map((item) => ({ id: item.id, selected: [] })),
  })
  const { answers } = draft.value
  const active = question.status === 'open' || question.status === 'pending'
  const update = (id: string, value: Omit<UserQuestionAnswer['answers'][number], 'id'>): void =>
    draft.change((saved) => ({ answers: saved.answers.map((item) => (item.id === id ? { id, ...value } : item)) }))
  const submit = async (answers: UserQuestionAnswer['answers']): Promise<void> => {
    if (await send({ kind: 'submit_form', task: question.taskId, version: question.version, form: question.questionId, sessionId: question.sessionId, values: { answers } })) draft.reset(draft.value)
  }
  const form = <QuestionForm question={question} disabled={disabled} active={active} answers={answers} update={update} submit={submit} />
  return active ? (
    form
  ) : (
    <Disclosure
      className="completed-question"
      summary={
        <>
          {question.status === 'skipped' ? '已跳过问答' : question.status === 'cancelled' ? '问答已取消' : question.status === 'unavailable' ? '问答已结束' : '已提交回答'} ·{' '}
          {question.questions.length} 个问题
        </>
      }
    >
      {form}
    </Disclosure>
  )
}
