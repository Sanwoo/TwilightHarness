import { Fragment, useContext, type ReactElement, type ReactNode } from 'react'
import { PresentedFiles } from '../resources/presented-files.tsx'
import { HistoryRequestContext } from './conversation-history-context.ts'

import type { ConversationTurnDisplay } from '@workspace/shared/resources'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { Moon } from 'lucide-react'
import { conversationExchanges, deliveryLabels, type ConversationDisplayTurn, type ConversationEntry } from '../execution/task-presentation.ts'
import { TodoList } from '../execution/todo-list.tsx'
import { useTaskStream } from '../execution/use-task-stream.ts'
import { TurnWorkspaceChanges } from '../resources/turn-workspace-changes.tsx'
import { ForkMessageButton } from '../sessions/session-fork.tsx'
import { ConversationMessage } from './conversation-message.tsx'

/** Keep a saved or transient response at the same keyed seat throughout durable handoff. */
const Reply = ({ entry, pending, turn, forkable }: { entry: ConversationEntry; pending?: boolean; turn: ConversationTurnDisplay; forkable: boolean }): ReactElement => (
  <section aria-label={pending ? '正在生成的助手文本' : '已保存的助手文本'} aria-busy={pending} data-message-id={entry.id} tabIndex={-1}>
    <ConversationMessage entry={entry} pending={pending} />
    {forkable && !pending ? <ForkMessageButton entry={entry} turn={turn} /> : null}
    {entry.interrupted ? (
      <p className="conversation-note">生成已中断，以上为未完成片段。</p>
    ) : pending ? (
      <p className="conversation-note" role="status">
        正在生成…
      </p>
    ) : null}
  </section>
)

type TaskStreamState = ReturnType<typeof useTaskStream>['stream']

const turnReplyRows = (messages: ConversationEntry[], stream: TaskStreamState) => {
  const rows = messages.filter((message): boolean => message.role === 'assistant')
  const saved = new Set(rows.map((message): string => message.id))
  const previews = [...(stream?.previous ?? []), ...(stream ? [stream] : [])].filter((message): boolean => !!message.text && !saved.has(message.committedId ?? message.id ?? ''))
  return [
    ...rows.map((entry) => ({ entry, pending: false })),
    ...previews.map((message) => ({
      pending: !message.interrupted,
      entry: {
        id: message.id ?? message.committedId ?? message.requestId,
        role: 'assistant' as const,
        text: message.text,
        at: 0,
        truncated: message.truncated,
        ...(message.interrupted !== undefined ? { interrupted: message.interrupted } : {}),
      },
    })),
  ]
}

/** Only this active response list subscribes to token updates; historical turns never subscribe. */
const TurnReplies = ({
  messages,
  scope,
  projectId,
  taskId,
  version,
  access,
  active,
  turn,
  forkable,
}: {
  messages: ConversationEntry[]
  scope: LocalScopeInput
  projectId: string
  taskId: string
  version: number
  access: string
  active: boolean
  turn: ConversationTurnDisplay
  forkable: boolean
}): ReactElement => {
  const history = useContext(HistoryRequestContext)
  const { stream, failed } = useTaskStream({
    scope,
    projectId,
    taskId,
    version,
    access,
    enabled: active,
    child: history?.child,
    conversationId: history?.conversationId,
  })
  const combined = turnReplyRows(messages, stream)
  return (
    <>
      {failed ? (
        <p className="conversation-note" role="status">
          实时输出读取失败，正在重试。
        </p>
      ) : null}
      {combined.map(({ entry, pending }): ReactElement => (
        <Reply key={entry.id} entry={entry} pending={pending} turn={turn} forkable={forkable} />
      ))}
    </>
  )
}

/** Render one persisted round's input, process, reply with stable disclosure ownership. */
export const ConversationTurn = ({
  group,
  scope,
  projectId,
  access,
  active,
  streaming,

  process,
  children,
  sequential: sequentialInput,
  forkable: forkableInput,
}: {
  group: ConversationDisplayTurn
  scope: LocalScopeInput
  projectId: string
  access: string
  active: boolean
  streaming: boolean

  process?: ReactNode
  children?: ReactNode
  sequential?: boolean
  forkable?: boolean
}): ReactElement => {
  const sequential = sequentialInput === undefined ? false : sequentialInput
  const forkable = forkableInput === undefined ? false : forkableInput
  return (
    <section className="conversation-turn" data-turn-id={group.turn.id} data-turn-task={group.turn.taskId} aria-label={`第 ${group.turn.order + 1} 轮`}>
      <p className="conversation-note turn-heading">{`第 ${group.turn.order + 1} 轮`}</p>
      {(sequential ? conversationExchanges(group.messages) : [group.messages]).map((messages, index, exchanges): ReactElement => {
        const isLast = index === exchanges.length - 1
        return (
          <Fragment key={sequential ? (messages[0]?.id ?? 'pending') : 'turn'}>
            {messages
              .filter((entry): boolean => entry.role === 'user')
              .map((entry): ReactElement => (
                <article key={entry.id} className="chat-message chat-message-user" aria-label="你的消息" data-message-id={entry.id} tabIndex={-1}>
                  <div className="message-content">
                    <ConversationMessage key={entry.contentVersion ?? entry.id} entry={entry} taskVersion={group.turn.taskVersion} />
                    {forkable ? <ForkMessageButton entry={entry} turn={group.turn} /> : null}
                    {entry.delivery ? <small className="message-delivery">{deliveryLabels[entry.delivery]}</small> : null}
                  </div>
                </article>
              ))}
            <article className="chat-message chat-message-assistant" aria-label="助手消息">
              <Moon className="message-avatar" aria-hidden="true" />
              <div className="message-content">
                <p className="message-author">Twilight</p>
                {group.turn.taskId && isLast ? process : null}
                {isLast && group.turn.todos ? <TodoList todos={group.turn.todos} /> : null}
                <TurnReplies
                  messages={messages}
                  scope={scope}
                  projectId={projectId}
                  taskId={group.turn.taskId}
                  version={group.turn.taskVersion}
                  access={access}
                  active={active && streaming && isLast}
                  turn={group.turn}
                  forkable={forkable}
                />
                {isLast ? <PresentedFiles scope={scope} projectId={projectId} taskId={group.turn.taskId} turnId={group.turn.execution?.turnId ?? group.turn.id} /> : null}
                {isLast ? <TurnWorkspaceChanges scope={scope} projectId={projectId} taskId={group.turn.taskId} index={group.turn.workspaceChanges} /> : null}
                {isLast ? children : null}
              </div>
            </article>
          </Fragment>
        )
      })}
    </section>
  )
}
