import { type TeamAction, type TeamAddress, type TeamReceipt, type TeamView, teamMessageBytes, teamMessageContent, teamMessageLimit } from '@workspace/shared/tasks'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Textarea } from '@workspace/ui/components/textarea'
import type { ReactElement, SubmitEvent } from 'react'
import { createSessionDraft } from '../../app/session-draft.ts'

const messageDrafts = createSessionDraft<{ message: string }>()

const TeamMessageActions = ({
  member,
  disabled,
  overLimit,
  hasMessage,
  onInterrupt,
}: {
  member: TeamView['members'][number]
  disabled: boolean
  overLimit: boolean
  hasMessage: boolean
  onInterrupt: () => void
}): ReactElement => (
  <div className="flex flex-wrap gap-2">
    <Button size="sm" variant="outline" disabled={disabled || overLimit || !hasMessage}>
      发送消息
    </Button>
    <Button type="button" size="sm" variant="ghost" disabled={disabled || !member.resident} onClick={onInterrupt}>
      中断队友
    </Button>
  </div>
)

/** Drafted message and interrupt controls for one active team member. */
export const TeamMessageForm = ({
  address,
  member,
  disabled,
  act,
}: {
  address: TeamAddress
  member: TeamView['members'][number]
  disabled: boolean
  act: (action: TeamAction) => Promise<TeamReceipt | null>
}): ReactElement => {
  const draft = messageDrafts.useDraft(address, JSON.stringify([address.projectId, address.conversationId, member.id]), { message: '' })
  const { message } = draft.value
  const bytes = teamMessageBytes(teamMessageContent('lead', message))
  return (
    <form
      aria-label={`发送给 ${member.name}`}
      className="mt-4 flex min-w-0 flex-col gap-4"
      onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
        event.preventDefault()
        if (!disabled && bytes <= teamMessageLimit && message.trim())
          void act({ kind: 'message', target: member.name, message }).then((receipt): void => {
            if (receipt) draft.reset(draft.value)
          })
      }}
    >
      <Field>
        <FieldLabel htmlFor={`team-message-${member.id}`}>给 {member.name} 的消息</FieldLabel>
        <Textarea
          id={`team-message-${member.id}`}
          name="message"
          value={message}
          onChange={(event): void => draft.change({ message: event.target.value })}
          aria-describedby={`team-budget-${member.id}`}
          aria-invalid={bytes > teamMessageLimit}
          required
          disabled={disabled}
        />
        <p id={`team-budget-${member.id}`} role="status" className="text-muted-foreground text-xs">
          {bytes.toLocaleString()} / {teamMessageLimit.toLocaleString()} UTF-8 字节（含发送者前缀与 JSON）{bytes > teamMessageLimit ? '；已超限，请缩短消息，原文已保留。' : ''}
        </p>
      </Field>
      <TeamMessageActions
        member={member}
        disabled={disabled}
        overLimit={bytes > teamMessageLimit}
        hasMessage={!!message.trim()}
        onInterrupt={(): void => {
          void act({ kind: 'interrupt', target: member.name })
        }}
      />
    </form>
  )
}
