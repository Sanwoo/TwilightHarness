/** Question form fields, option controls and submission actions for user questions. */
import type { ReactElement } from 'react'
import { Field, FieldContent, FieldGroup, FieldLabel, FieldDescription, FieldSet, FieldLegend } from '@workspace/ui/components/field'
import { Textarea } from '@workspace/ui/components/textarea'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Button } from '@workspace/ui/components/button'
import { type UserQuestionAnswer, type UserQuestionState, questionAnswerSkipped } from '@workspace/shared/tasks'
import { SafeMarkdown } from '../markdown/safe-markdown.tsx'
import { RadioGroup, RadioGroupItem } from '@workspace/ui/components/radio-group'

type QuestionItem = UserQuestionState['questions'][number]
type QuestionAnswerItem = UserQuestionAnswer['answers'][number]

const questionStatusText = (question: UserQuestionState): string =>
  question.status === 'open'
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
            : '回答已提交'

const QuestionFormHeader = ({ question, active }: { question: UserQuestionState; active: boolean }): ReactElement => (
  <>
    <h3>{question.tool === 'review' ? '正文评审' : '需要你的回答'}</h3>
    <p role="status">{questionStatusText(question)}</p>
    {question.timedOutAt && !active ? <p>{question.answer ? '这份问答曾超时，答卷通过会话消息提交。' : '这份问答曾超时，未收到答卷。'}</p> : null}
  </>
)

const QuestionOptionContent = ({ option, inputId, optionIndex }: { option: NonNullable<QuestionItem['options']>[number]; inputId: string; optionIndex: number }): ReactElement => (
  <FieldContent>
    <FieldLabel htmlFor={`${inputId}-option-${optionIndex}`}>{option.label}</FieldLabel>
    {option.description ? <FieldDescription id={`${inputId}-description-${optionIndex}`}>{option.description}</FieldDescription> : null}
  </FieldContent>
)

const MultiSelectOptions = ({
  item,
  inputId,
  answer,
  update,
}: {
  item: QuestionItem
  inputId: string
  answer: QuestionAnswerItem
  update: (id: string, value: Omit<QuestionAnswerItem, 'id'>) => void
}): ReactElement => (
  <>
    {item.options?.map((option, optionIndex): ReactElement => (
      <Field key={option.label} orientation="horizontal" className="question-option">
        <Checkbox
          id={`${inputId}-option-${optionIndex}`}
          aria-describedby={option.description ? `${inputId}-description-${optionIndex}` : undefined}
          checked={answer.selected.includes(option.label)}
          onCheckedChange={(checked): void =>
            update(item.id, {
              selected: checked === true ? [...answer.selected, option.label] : answer.selected.filter((label) => label !== option.label),
              ...(answer.custom !== undefined ? { custom: answer.custom } : {}),
            })
          }
        />
        <QuestionOptionContent option={option} inputId={inputId} optionIndex={optionIndex} />
      </Field>
    ))}
  </>
)

const SingleSelectOptions = ({
  item,
  inputId,
  answer,
  disabled,
  update,
}: {
  item: QuestionItem
  inputId: string
  answer: QuestionAnswerItem
  disabled: boolean
  update: (id: string, value: Omit<QuestionAnswerItem, 'id'>) => void
}): ReactElement => (
  <RadioGroup aria-label={item.question} value={answer.selected[0] ?? ''} disabled={disabled} onValueChange={(value) => update(item.id, { selected: [value] })}>
    {item.options?.map((option, optionIndex) => (
      <Field key={option.label} orientation="horizontal" className="question-option">
        <RadioGroupItem id={`${inputId}-option-${optionIndex}`} value={option.label} aria-describedby={option.description ? `${inputId}-description-${optionIndex}` : undefined} />
        <QuestionOptionContent option={option} inputId={inputId} optionIndex={optionIndex} />
      </Field>
    ))}
  </RadioGroup>
)

const QuestionItemFields = ({
  item,
  index,
  question,
  answer,
  active,
  disabled,
  update,
}: {
  item: QuestionItem
  index: number
  question: UserQuestionState
  answer: QuestionAnswerItem | undefined
  active: boolean
  disabled: boolean
  update: (id: string, value: Omit<QuestionAnswerItem, 'id'>) => void
}): ReactElement => {
  const inputId = `question-${question.questionId}-${index}`
  return (
    <FieldSet disabled={disabled || !active}>
      <FieldLegend>{item.header || item.question}</FieldLegend>
      {item.header ? <p>{item.question}</p> : null}
      {item.detail ? <SafeMarkdown text={item.detail} /> : null}
      {!active ? (
        <p>{answer ? (questionAnswerSkipped(answer) ? '已跳过' : [...answer.selected, ...(answer.custom ? [answer.custom] : [])].join('；')) : '未收到答卷'}</p>
      ) : (
        <>
          {item.multiSelect ? (
            <MultiSelectOptions item={item} inputId={inputId} answer={answer!} update={update} />
          ) : item.options?.length ? (
            <SingleSelectOptions item={item} inputId={inputId} answer={answer!} disabled={disabled} update={update} />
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
}

const QuestionFormActions = ({ question, disabled, submit }: { question: UserQuestionState; disabled: boolean; submit: (answers: UserQuestionAnswer['answers']) => Promise<void> }): ReactElement => (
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
)

/** Complete question form with draft answers, status text and submit/skip actions. */
export const QuestionForm = ({
  question,
  disabled,
  active,
  answers,
  update,
  submit,
}: {
  question: UserQuestionState
  disabled: boolean
  active: boolean
  answers: QuestionAnswerItem[]
  update: (id: string, value: Omit<QuestionAnswerItem, 'id'>) => void
  submit: (answers: UserQuestionAnswer['answers']) => Promise<void>
}): ReactElement => (
  <form
    aria-label="回答表单"
    className="parameter-form"
    onSubmit={(event): void => {
      event.preventDefault()
      void submit(answers)
    }}
  >
    <QuestionFormHeader question={question} active={active} />
    <FieldGroup>
      {question.questions.map((item, index): ReactElement => (
        <QuestionItemFields
          key={item.id}
          item={item}
          index={index}
          question={question}
          answer={active ? answers[index]! : question.answer?.answers.find((entry) => entry.id === item.id)}
          active={active}
          disabled={disabled}
          update={update}
        />
      ))}
    </FieldGroup>
    {active ? <QuestionFormActions question={question} disabled={disabled} submit={submit} /> : null}
  </form>
)
