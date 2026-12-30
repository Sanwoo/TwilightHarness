/**
 * Module: renderer/workbench/conversation/conversation-message-expansion
 * Responsibility: sequential chunk expansion state and explicit retry for truncated conversation messages.
 * Boundary: reads chunks through desktopClient after authorization; partial text is never labelled complete.
 */
import { useContext, useEffect, useEffectEvent, useRef, useState } from 'react'
import { settleAsync } from '../../app/async-result.ts'
import { useReadingVisible } from '../../hooks/reading-visibility.ts'
import type { ConversationHistoryRequest } from '@workspace/shared/resources'
import type { ConversationEntry } from '../execution/task-presentation.ts'
import { desktopClient } from '../../app/clients/sessions.ts'
import { HistoryExpansionContext, HistoryRequestContext } from './conversation-history-context.ts'

interface ExpandedMessage {
  identity: string
  text: string
  bytes: number
  cursor: string | undefined
  done: boolean
  busy: boolean
  error: boolean
}

const initialExpansion = (identity: string, cursor: string | undefined): ExpandedMessage => ({
  identity,
  text: '',
  bytes: 0,
  cursor,
  done: false,
  busy: false,
  error: false,
})

const expandChunks = async ({
  input,
  entry,
  identity,
  active,
  readingVisible,
  state,
  setExpanded,
}: {
  input: ConversationHistoryRequest
  entry: ConversationEntry
  identity: string
  active: { current: string }
  readingVisible: { current: boolean }
  state: { text: string; bytes: number; cursor: string | undefined }
  setExpanded: (next: ExpandedMessage) => void
}): Promise<void> => {
  while (state.cursor) {
    const result = await desktopClient.getConversationContent({ ...input, messageId: entry.id, contentCursor: state.cursor })
    if (active.current !== identity) return
    if (result.offset !== state.bytes) throw new Error('Message chunk gap')
    state.bytes += new TextEncoder().encode(result.text).byteLength
    state.text += result.text
    state.cursor = result.nextCursor ?? undefined
    setExpanded({ identity, ...state, done: !state.cursor, busy: !!state.cursor && readingVisible.current, error: false })
    if (!readingVisible.current) return
  }
}

/** Own the authorized expansion state for one message identity and expose explicit read/retry actions. */
export const useMessageExpansion = (entry: ConversationEntry, pending: boolean): { expanded: ExpandedMessage; incomplete: boolean; request: () => void } => {
  const visible = useReadingVisible()
  const [requested, setRequested] = useState(false)
  const input = useContext(HistoryRequestContext)
  const restore = useContext(HistoryExpansionContext)
  const restoring = restore?.messageId === entry.id && restore?.taskId === entry.taskId
  const running = useRef(false)
  const identity = JSON.stringify([input?.scopeId, input?.generation, input?.projectId, input?.conversationId, input?.child, entry.id, entry.contentVersion])
  const [expanded, setExpanded] = useState(() => initialExpansion(identity, entry.contentCursor))
  if (expanded.identity !== identity) setExpanded(initialExpansion(identity, entry.contentCursor))
  const active = useRef(identity)
  const readingVisible = useRef(visible)
  useEffect((): void => {
    readingVisible.current = visible
  }, [visible])
  useEffect((): (() => void) => {
    active.current = identity
    return (): void => {
      active.current = ''
    }
  }, [identity])
  /** Fetch sequential UTF-8 chunks, retaining the last acknowledged cursor for an exact retry. */
  const expand = async (): Promise<void> => {
    if (!input || !readingVisible.current || running.current || expanded.done) return
    running.current = true
    const state = { text: expanded.text, bytes: expanded.bytes, cursor: expanded.cursor ?? entry.contentCursor }
    setExpanded((previous) => ({ ...previous, busy: true, error: false }))
    const outcome = await settleAsync(() => expandChunks({ input, entry, identity, active, readingVisible, state, setExpanded }))
    if (!outcome.ok && active.current === identity) setExpanded({ identity, ...state, done: false, busy: false, error: true })
    running.current = false
  }
  const startExpansion = useEffectEvent((): void => {
    void expand()
  })
  useEffect((): (() => void) | undefined => {
    if ((!restoring && !requested) || !visible || pending || !entry.truncated || expanded.done || expanded.error) return
    const timer = setTimeout((): void => {
      startExpansion()
    }, 0)
    return (): void => clearTimeout(timer)
    // A restoration starts once per authorized identity; chunk updates and retries own their own cursor.
  }, [restoring, requested, identity, pending, visible, entry.truncated, expanded.done, expanded.error])
  return {
    expanded,
    incomplete: !!entry.truncated && !expanded.done,
    request: (): void => {
      setRequested(true)
      void expand()
    },
  }
}
