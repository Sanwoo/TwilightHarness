import { useReadingVisible } from '../../hooks/reading-visibility.ts'
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { ConversationHistoryRequest, ReadingAnchor, TaskConversationView } from '@workspace/shared'
import { mergeHistoryPage } from './conversation-history-state.ts'

export interface Reader {
  viewport: RefObject<HTMLDivElement | null>
  conversation: TaskConversationView | undefined
  busy: boolean
  error: string
  following: boolean
  expansion: { taskId: string; messageId: string } | null
  scroll: () => void
  pause: () => void
  older: () => void
  newer: () => void
  latest: () => void
  navigate: (taskId: string) => void
  retry: () => void
}
type Action = { kind: 'older' | 'newer' | 'latest' | 'refresh' } | { kind: 'anchor'; anchor: ReadingAnchor }

/** Own one authorized reading window, compensating stable message geometry across prepend, resize and live appends. */
export const useConversationHistory = ({
  input,
  access,
  details,
  enabled = true,
  revision,
  retention,
  visible: selected = true,
}: {
  input: ConversationHistoryRequest
  access: string
  details?: TaskConversationView
  /** False removes the readable view; visibility only pauses its reads. */
  enabled?: boolean
  revision?: number
  retention?: { load: () => ReadingAnchor | null; save: (anchor: ReadingAnchor) => void }
  /** Retain this reading position while its panel is hidden. */
  visible?: boolean
}): Reader => {
  const panelVisible = useReadingVisible()
  const visible = selected && panelVisible
  const key = JSON.stringify([input.scopeId, input.generation, input.projectId, input.conversationId, input.child ? input.taskId : undefined, input.taskVersion, input.child, access])
  const viewport = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<{ key: string; view?: TaskConversationView; busy: boolean; error: string; following: boolean; expansion?: { taskId: string; messageId: string } }>({
    key,
    busy: enabled,
    error: '',
    following: true,
  })
  const current = useRef({
    key,
    input,
    enabled,
    visible,
    view: undefined as TaskConversationView | undefined,
    following: true,
    ready: false,
    request: 0,
    anchor: null as ReadingAnchor | null,
    landing: null as ReadingAnchor | null,
    action: { kind: 'latest' } as Action,
    programmatic: false,
    revision,
  })
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const frame = useRef<number | undefined>(undefined)
  const scrollPending = useRef(false)
  const messageIndex = useRef<{ messages: TaskConversationView['messages'] | undefined; ids: Set<string> }>({ messages: undefined, ids: new Set() })
  /** Capture the first visible stable message, including its pixel offset within the scroll viewport. */
  const capture = (): ReadingAnchor | null => {
    const node = viewport.current
    if (!node || !node.clientHeight) return null
    const messages = current.current.view?.messages
    if (messageIndex.current.messages !== messages) messageIndex.current = { messages, ids: new Set(messages?.map((message) => message.id)) }
    const top = node.getBoundingClientRect().top
    const elements = node.querySelectorAll<HTMLElement>('[data-message-id]')
    let first = 0
    let end = elements.length
    while (first < end) {
      const middle = (first + end) >>> 1
      if (elements[middle]!.getBoundingClientRect().bottom <= top + 1) first = middle + 1
      else end = middle
    }
    while (first < elements.length && !messageIndex.current.ids.has(elements[first]!.dataset.messageId ?? '')) first++
    const message = elements[first]
    const taskId = message?.closest<HTMLElement>('[data-turn-task]')?.dataset.turnTask
    return message && taskId
      ? {
          projectId: input.projectId,
          conversationId: input.conversationId,
          taskId,
          messageId: message.dataset.messageId!,
          offset: message.getBoundingClientRect().top - top,
          following: current.current.following,
          expanded: !!message.querySelector('[data-message-complete="true"]'),
        }
      : null
  }
  /** Flush only IDs and geometry through the scoped preference bridge; failures remain visible. */
  const save = (): void => {
    clearTimeout(saveTimer.current)
    const anchor = current.current.anchor
    if (anchor && input.child) retention?.save(anchor)
    if (anchor && current.current.enabled && !input.child)
      void window.harness!.saveReadingAnchor({ scopeId: input.scopeId, generation: input.generation, anchor }).catch((): void => {
        if (current.current.key === key) setState((state) => ({ ...state, error: '阅读位置保存失败；当前阅读位置仍保留。' }))
      })
  }
  /** Scroll and layout notifications share one geometry read per animation frame. */
  const scheduleCapture = (): void => {
    if (frame.current !== undefined) return
    frame.current = requestAnimationFrame((): void => {
      frame.current = undefined
      scrollPending.current = false
      const reader = current.current
      reader.programmatic = false
      reader.anchor = capture() ?? reader.anchor
      clearTimeout(saveTimer.current)
      saveTimer.current = setTimeout(save, 500)
    })
  }
  /** Keep browser anchoring and our semantic anchoring from applying the same compensation twice. */
  const land = (): void => {
    const node = viewport.current,
      reader = current.current
    if (!node || !node.clientHeight || !reader.ready || !reader.visible || scrollPending.current) return
    reader.programmatic = true
    if (reader.following && !window.getSelection()?.toString()) node.scrollTop = node.scrollHeight
    else {
      const anchor = reader.landing ?? reader.anchor
      const message = anchor ? node.querySelector<HTMLElement>(`[data-turn-task="${CSS.escape(anchor.taskId)}"] [data-message-id="${CSS.escape(anchor.messageId)}"]`) : undefined
      if (message && anchor) {
        // Restore the full-message geometry before applying an offset saved inside expanded Markdown.
        const truncated = reader.view?.messages.find((entry): boolean => entry.id === anchor.messageId && entry.taskId === anchor.taskId)?.truncated
        if (anchor.expanded && truncated && !message.querySelector('[data-message-complete="true"]')) {
          reader.programmatic = false
          return
        }
        node.scrollTop += message.getBoundingClientRect().top - node.getBoundingClientRect().top - anchor.offset
        if (reader.landing) message.focus({ preventScroll: true })
        reader.landing = null
      }
    }
    scheduleCapture()
  }
  /** Cancel obsolete reads and request bounded pages until an incremental index is ready. */
  const load = async (action: Action): Promise<void> => {
    const reader = current.current
    if (!reader.enabled || !reader.visible) return
    const request = ++reader.request
    reader.action = action
    reader.landing = null
    if (action.kind !== 'latest' && action.kind !== 'refresh') reader.following = false
    reader.anchor = capture() ?? reader.anchor
    setState((state) => ({ ...state, key, busy: true, error: '', following: reader.following }))
    const cursor = action.kind === 'older' ? reader.view?.page?.nextCursor : action.kind === 'newer' ? reader.view?.page?.newerCursor : undefined
    try {
      let result: TaskConversationView
      do {
        result = await window.harness!.getConversationHistory({
          ...reader.input,
          ...(cursor ? { cursor } : {}),
          ...(action.kind === 'anchor' ? { anchor: { taskId: action.anchor.taskId, ...(action.anchor.messageId ? { messageId: action.anchor.messageId } : {}) } } : {}),
        })
        if (reader !== current.current || reader.key !== key || request !== reader.request) return
      } while (result.page?.indexing)
      reader.ready = true
      reader.view = mergeHistoryPage(reader.view, result, action.kind === 'latest' || action.kind === 'anchor')
      if (action.kind === 'latest') reader.following = true
      if (action.kind === 'anchor') reader.landing = { ...action.anchor, messageId: action.anchor.messageId || result.messages[0]?.id || '' }
      setState({
        key,
        view: reader.view,
        busy: false,
        error: '',
        following: reader.following,
        ...(action.kind === 'anchor' && action.anchor.expanded ? { expansion: { taskId: action.anchor.taskId, messageId: action.anchor.messageId } } : {}),
      })
    } catch {
      if (reader !== current.current || request !== reader.request) return
      reader.ready = true
      setState((state) => ({ ...state, key, busy: false, error: '记录读取失败：文件、游标或授权可能已变化。可重试，或回到最新重新读取。', following: reader.following }))
    }
  }
  useEffect((): (() => void) => {
    const reader = { ...current.current, key, input, enabled, view: undefined, following: true, ready: false, request: 0, anchor: null, landing: null, revision }
    current.current = reader
    return (): void => {
      save()
      reader.request++
      reader.ready = false
      clearTimeout(saveTimer.current)
      cancelAnimationFrame(frame.current ?? 0)
      frame.current = undefined
      scrollPending.current = false
    }
    // The key includes all authority; task head changes within a conversation preserve the reading seat.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled])
  useEffect(() => {
    const reader = current.current
    reader.visible = visible
    reader.input = input
    if (!enabled || !visible) return
    reader.revision = revision
    const request = reader.request
    if (reader.ready) void load({ kind: 'refresh' })
    else
      void (async (): Promise<void> => {
        try {
          const anchor = input.child ? (retention?.load() ?? null) : await window.harness!.getReadingAnchor(input)
          if (current.current !== reader || reader.request !== request || !reader.visible) return
          await load(anchor && !anchor.following ? { kind: 'anchor', anchor } : { kind: 'latest' })
        } catch {
          if (current.current === reader && reader.request === request && reader.visible) await load({ kind: 'latest' })
        }
      })()
    return () => {
      reader.visible = false
      reader.request++
    }
    // Visibility pauses the reader without retiring its authorized view or anchor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, visible])
  useEffect((): void => {
    const reader = current.current
    reader.input = input
    if (!reader.ready || !details || reader.key !== key) return
    if (!details.page && details.unavailable) {
      reader.view = undefined
      // Authority loss must synchronously remove the old body after the new main snapshot arrives.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setState((state) => ({ ...state, view: undefined, error: '历史记录不可用，请检查本机文件与访问授权后重试。' }))
      return
    }
    if (!visible) return
    reader.view = mergeHistoryPage(reader.view, details)
    setState((state) => ({ ...state, view: reader.view }))
    // Details already carry the current task revision and authorization fingerprint.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [details, key, input.taskId, visible])
  useEffect((): void => {
    const reader = current.current
    if (!enabled || !visible || !reader.ready || state.busy || reader.revision === revision) return
    reader.revision = revision
    void load({ kind: 'refresh' })
    // Revision refreshes share the paging owner and preserve the user's reading position.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, visible, revision, state.busy])
  // Draft edits do not change history geometry; ResizeObserver handles real content and viewport resizes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(land, [key, enabled, visible, state.view, state.busy, state.following, state.expansion])
  useLayoutEffect(
    () => (): void => {
      // Capture a last scroll before DOM removal; passive cleanup persists this same scoped anchor.
      if (scrollPending.current) current.current.anchor = capture() ?? current.current.anchor
    },
    // Capture the old viewport only when its authority changes or it unmounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  )
  useEffect((): (() => void) => {
    const observer = new ResizeObserver(land)
    if (viewport.current) observer.observe(viewport.current)
    if (viewport.current?.firstElementChild) observer.observe(viewport.current.firstElementChild)
    return (): void => observer.disconnect()
    // Geometry callbacks read mutable reader state, not a snapshot of a previous page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return {
    viewport,
    conversation: enabled && state.key === key ? state.view : undefined,
    busy: state.busy && visible,
    error: state.error,
    following: state.following,
    expansion: state.key === key ? (state.expansion ?? null) : null,
    /** A real reader scroll owns follow intent; layout compensation does not. */
    scroll: (): void => {
      const reader = current.current,
        node = viewport.current
      if (!node || !node.clientHeight || !reader.ready || reader.programmatic) return
      reader.landing = null
      scrollPending.current = true
      const following = !reader.view?.page?.hasLater && node.scrollHeight - node.scrollTop - node.clientHeight < 24
      if (reader.following !== following) {
        reader.following = following
        setState((state) => ({ ...state, following }))
      }
      scheduleCapture()
    },
    /** Explicit history interaction releases tail ownership before content changes height. */
    pause: (): void => {
      if (current.current.following) {
        current.current.following = false
        setState((state) => ({ ...state, following: false }))
      }
      current.current.anchor = capture()
    },
    older: (): void => {
      void load({ kind: 'older' })
    },
    newer: (): void => {
      void load({ kind: 'newer' })
    },
    latest: (): void => {
      void load({ kind: 'latest' })
    },
    navigate: (taskId: string): void => {
      void load({ kind: 'anchor', anchor: { projectId: input.projectId, conversationId: input.conversationId, taskId, messageId: '', offset: 12, following: false } })
    },
    retry: (): void => {
      void load(current.current.action)
    },
  }
}
