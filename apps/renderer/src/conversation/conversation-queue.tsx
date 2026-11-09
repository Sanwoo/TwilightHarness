import { useState, type ReactElement } from 'react'
import type { ConversationView, TaskCommand, TaskReceipt } from '@workspace/contracts'
import { Button } from '@workspace/ui/components/button'
import { Badge } from '@workspace/ui/components/badge'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Textarea } from '@workspace/ui/components/textarea'

const labels = { waiting: '等待', claimed: '已领取', processing: '处理中', completed: '已完成', consumed: '已提交模型', failed: '失败 · 草稿已保留', withdrawn: '已撤回' }

/** Render durable queue facts; only an unclaimed item offers edit/withdraw, with revision checks on the owner. */
export const ConversationQueue = ({
  conversation,
  receipts,
  disabled,
  projectVersion,
  running,
  canResume,
  send,
  restore,
}: {
  conversation: ConversationView | undefined
  receipts: TaskReceipt[]
  disabled: boolean
  projectVersion: number
  running: boolean
  canResume: boolean
  send: (action: TaskCommand['action']) => Promise<void>
  restore: (text: string, chatInputId?: string) => void
}): ReactElement | null => {
  const [editing, setEditing] = useState<{ id: string; revision: number; text: string } | null>(null)
  if (!conversation?.turns.length) return null
  const rows = conversation.turns.filter((turn): boolean => !['completed', 'consumed', 'withdrawn'].includes(turn.status))
  if (!rows.length) return null
  return (
    <section aria-label="发送队列" className="flex max-h-64 flex-col gap-2 overflow-y-auto rounded-lg border p-3 text-sm">
      {(conversation.turnCount ?? 0) > conversation.turns.length ? <p>还有已保存的历史要求，可在对话历史中读取；排队项随处理进度继续显示。</p> : null}
      <div className="flex items-center justify-between gap-2">
        <strong>发送队列 · {rows.length}</strong>
        {conversation.held && canResume && conversation.turns.some((turn) => turn.status === 'waiting' && turn.wakeup) ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={(): void => {
              void send({ kind: 'resume_queue', project_version: projectVersion, confirm: 'inherit_authority' })
            }}
          >
            恢复队列
          </Button>
        ) : null}
      </div>
      {conversation.held ? <p role="status">队列已暂停。重启或执行失败后需重新确认；已领取的要求不可修改或撤回。</p> : null}
      <ol className="flex flex-col gap-2">
        {rows.map((turn): ReactElement => {
          const pending = receipts.some(
            ({ command, result }): boolean =>
              (command.action.kind === 'edit_turn' || command.action.kind === 'withdraw_turn' || command.action.kind === 'steer_turn') &&
              command.action.turn_id === turn.id &&
              result.status === 'applied' &&
              turn.revision <= command.action.turn_revision,
          )
          return (
            <li key={turn.id} className="flex flex-col gap-2 border-t pt-2">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate">{turn.text}</span>
                <Badge variant="secondary">
                  {turn.status === 'waiting'
                    ? turn.target === 'next-step'
                      ? turn.wakeup
                        ? '等待下一步'
                        : '等待下一步 · 不唤醒'
                      : '等待下一轮'
                    : turn.included.length && turn.consumedAt === undefined
                      ? '请求已构建 · 提交未确认'
                      : labels[turn.status]}
                </Badge>
              </div>
              {turn.source.kind !== 'user' ? (
                <p className="text-muted-foreground">
                  {turn.source.kind === 'user-question-reply' ? '问答回复' : '后台来源'}：{turn.source.kind} ·{' '}
                  {turn.source.kind === 'user-question-reply'
                    ? turn.source.callId
                    : turn.source.kind === 'goal'
                      ? `第 ${turn.source.round} 轮 · v${turn.source.revision} · ${turn.source.id}`
                      : turn.source.id}
                </p>
              ) : null}
              {turn.notice ? <p className="text-muted-foreground">{turn.notice}</p> : null}
              {pending ? <p role="status">修改已提交，等待执行电脑确认。</p> : null}
              {editing?.id === turn.id ? (
                <Field>
                  <FieldLabel htmlFor={`queue-${turn.id}`}>编辑排队要求</FieldLabel>
                  {turn.chatInputId ? <p>保存此处文本会移除本条要求的结构化引用与附件；需要保留时请先恢复草稿，再撤回重发。</p> : null}
                  <Textarea
                    id={`queue-${turn.id}`}
                    value={editing.text}
                    maxLength={2000}
                    onChange={(event): void => setEditing({ ...editing, revision: turn.text === editing.text ? turn.revision : editing.revision, text: event.target.value })}
                  />
                  {turn.status !== 'waiting' ? <p role="alert">要求已领取，无法保存修改；编辑草稿仍在此处。</p> : null}
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={disabled || pending || !editing.text.trim() || turn.status !== 'waiting'}
                      onClick={(): void => {
                        void send({ kind: 'edit_turn', turn_id: turn.id, turn_revision: turn.text === editing.text ? turn.revision : editing.revision, text: editing.text })
                      }}
                    >
                      保存排队要求
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={(): void => setEditing(null)}>
                      关闭编辑
                    </Button>
                  </div>
                </Field>
              ) : (
                <div className="flex gap-2">
                  {turn.status === 'waiting' && turn.source.kind === 'user' ? (
                    <>
                      <Button type="button" size="sm" variant="ghost" disabled={disabled || pending} onClick={(): void => setEditing({ id: turn.id, revision: turn.revision, text: turn.text })}>
                        编辑要求
                      </Button>
                      {running && !conversation.held && turn.target === 'next-turn' ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={disabled || pending}
                          onClick={(): void => {
                            void send({ kind: 'steer_turn', turn_id: turn.id, turn_revision: turn.revision })
                          }}
                        >
                          转为引导
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={disabled || pending}
                        onClick={(): void => {
                          void send({ kind: 'withdraw_turn', turn_id: turn.id, turn_revision: turn.revision })
                        }}
                      >
                        撤回要求
                      </Button>
                    </>
                  ) : (turn.status === 'failed' || (turn.status === 'claimed' && conversation.held)) && turn.source.kind === 'user' ? (
                    <Button type="button" size="sm" variant="ghost" onClick={(): void => restore(turn.text, turn.chatInputId)}>
                      恢复到输入框
                    </Button>
                  ) : null}
                </div>
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
