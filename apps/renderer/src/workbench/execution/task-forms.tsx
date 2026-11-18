import type { ReactElement } from 'react'
import { Field, FieldContent, FieldGroup, FieldLabel, FieldDescription, FieldSet, FieldLegend } from '@workspace/ui/components/field'
import { Textarea } from '@workspace/ui/components/textarea'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Button } from '@workspace/ui/components/button'
import type { TaskCommand, UserQuestionState, UserQuestionAnswer } from '@workspace/shared'
import { questionAnswerSkipped } from '@workspace/shared/tasks'
import { SafeMarkdown } from '../markdown/safe-markdown.tsx'
import { PlanReview } from './plan-review.tsx'
import { RadioGroup, RadioGroupItem } from '@workspace/ui/components/radio-group'
import { createSessionDraft } from '../../app/session-draft.ts'
import { useLocalView } from '../../app/local-state.ts'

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
  const form = (
    <form
      aria-label="回答表单"
      className="parameter-form"
      onSubmit={(event): void => {
        event.preventDefault()
        void submit(answers)
      }}
    >
      <h3>{question.tool === 'review' ? '正文评审' : '需要你的回答'}</h3>
      <p role="status">
        {question.status === 'open'
          ? question.deadline
            ? '等待提交；超时后会继续独立工作。'
            : '等待提交回答'
          : question.status === 'pending'
            ? '等待已超时；仍可提交，回答将作为后续消息送达。'
            : question.status === 'cancelled'
              ? '问答已取消'
              : question.status === 'unavailable'
                ? '原等待已结束或执行已重启，无法再提交。'
                : question.status === 'skipped'
                  ? '已提交：跳过'
                  : '回答已提交'}
      </p>
      {question.timedOutAt && !active ? <p>{question.answer ? '这份问答曾超时，答卷通过会话消息提交。' : '这份问答曾超时，未收到答卷。'}</p> : null}
      <FieldGroup>
        {question.questions.map((item, index): ReactElement => {
          const answer = active ? answers[index]! : question.answer?.answers.find((entry) => entry.id === item.id)
          const inputId = `question-${question.questionId}-${index}`
          return (
            <FieldSet key={item.id} disabled={disabled || !active}>
              <FieldLegend>{item.header || item.question}</FieldLegend>
              {item.header ? <p>{item.question}</p> : null}
              {item.detail ? <SafeMarkdown text={item.detail} /> : null}
              {!active ? (
                <p>{answer ? (questionAnswerSkipped(answer) ? '已跳过' : [...answer.selected, ...(answer.custom ? [answer.custom] : [])].join('；')) : '未收到答卷'}</p>
              ) : (
                <>
                  {item.multiSelect ? (
                    item.options?.map((option, optionIndex): ReactElement => (
                      <Field key={option.label} orientation="horizontal" className="question-option">
                        <Checkbox
                          id={`${inputId}-option-${optionIndex}`}
                          aria-describedby={option.description ? `${inputId}-description-${optionIndex}` : undefined}
                          checked={answer!.selected.includes(option.label)}
                          onCheckedChange={(checked): void =>
                            update(item.id, {
                              selected: checked === true ? [...answer!.selected, option.label] : answer!.selected.filter((label) => label !== option.label),
                              custom: answer!.custom,
                            })
                          }
                        />
                        <FieldContent>
                          <FieldLabel htmlFor={`${inputId}-option-${optionIndex}`}>{option.label}</FieldLabel>
                          {option.description ? <FieldDescription id={`${inputId}-description-${optionIndex}`}>{option.description}</FieldDescription> : null}
                        </FieldContent>
                      </Field>
                    ))
                  ) : item.options?.length ? (
                    <RadioGroup aria-label={item.question} value={answer!.selected[0] ?? ''} disabled={disabled} onValueChange={(value) => update(item.id, { selected: [value] })}>
                      {item.options.map((option, optionIndex) => (
                        <Field key={option.label} orientation="horizontal" className="question-option">
                          <RadioGroupItem id={`${inputId}-option-${optionIndex}`} value={option.label} aria-describedby={option.description ? `${inputId}-description-${optionIndex}` : undefined} />
                          <FieldContent>
                            <FieldLabel htmlFor={`${inputId}-option-${optionIndex}`}>{option.label}</FieldLabel>
                            {option.description ? <FieldDescription id={`${inputId}-description-${optionIndex}`}>{option.description}</FieldDescription> : null}
                          </FieldContent>
                        </Field>
                      ))}
                    </RadioGroup>
                  ) : null}
                  <Field>
                    <FieldLabel htmlFor={inputId}>{question.questions.length === 1 && !item.options?.length ? '回答' : '自定义回答'}</FieldLabel>
                    <Textarea
                      id={inputId}
                      value={answer!.custom ?? ''}
                      maxLength={2000}
                      onChange={(event): void => update(item.id, { selected: item.multiSelect ? answer!.selected : [], custom: event.target.value })}
                    />
                    <FieldDescription>{item.multiSelect ? '可多选并补充文字；' : ''}留空并提交表示跳过此题。</FieldDescription>
                  </Field>
                </>
              )}
            </FieldSet>
          )
        })}
      </FieldGroup>
      {active ? (
        <>
          <p>选项和文字在提交前仅保留为草稿。回答与跳过均不授予操作权限。</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={disabled}>提交回答</Button>
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={(): void => {
                void submit(question.questions.map((item) => ({ id: item.id, selected: [] })))
              }}
            >
              跳过全部
            </Button>
          </div>
        </>
      ) : null}
    </form>
  )
  return active ? (
    form
  ) : (
    <details className="completed-question">
      <summary>
        {question.status === 'skipped' ? '已跳过问答' : question.status === 'cancelled' ? '问答已取消' : question.status === 'unavailable' ? '问答已结束' : '已提交回答'} · {question.questions.length}{' '}
        个问题
      </summary>
      {form}
    </details>
  )
}
