import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { ConversationHistoryRequest, ReadingAnchor, TaskConversationView } from '@workspace/contracts'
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
export const useConversationHistory = (
  input: ConversationHistoryRequest,
  access: string,
  details: TaskConversationView | undefined,
  enabled = true,
  revision?: number,
  retention?: { load: () => ReadingAnchor | null; save: (anchor: ReadingAnchor) => void },
): Reader => {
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
  /** Capture the first visible stable message, including its pixel offset within the scroll viewport. */
  const capture = (): ReadingAnchor | null => {
    const node = viewport.current
    if (!node || !node.clientHeight) return null
    const top = node.getBoundingClientRect().top
    const message = [...node.querySelectorAll<HTMLElement>('[data-message-id]')].find(
      (element): boolean => element.getBoundingClientRect().bottom > top + 1 && !!current.current.view?.messages.some((message): boolean => message.id === element.dataset.messageId),
    )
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
  /** Keep browser anchoring and our semantic anchoring from applying the same compensation twice. */
  const land = (): void => {
    const node = viewport.current,
      reader = current.current
    if (!node || !node.clientHeight || !reader.ready) return
    reader.programmatic = true
    if (reader.following && !window.getSelection()?.toString()) node.scrollTop = node.scrollHeight
    else {
      const anchor = reader.landing ?? reader.anchor
      const message = anchor
        ? [...node.querySelectorAll<HTMLElement>('[data-message-id]')].find(
            (item): boolean => item.dataset.messageId === anchor.messageId && item.closest<HTMLElement>('[data-turn-task]')?.dataset.turnTask === anchor.taskId,
          )
        : undefined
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
    cancelAnimationFrame(frame.current ?? 0)
    frame.current = requestAnimationFrame((): void => {
      reader.programmatic = false
      reader.anchor = capture() ?? reader.anchor
      saveTimer.current = setTimeout(save, 500)
    })
  }
  /** Cancel obsolete reads and request bounded pages until an incremental index is ready. */
  const load = async (action: Action): Promise<void> => {
    const reader = current.current
    if (!enabled) return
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
    if (enabled)
      void (async (): Promise<void> => {
        try {
          const anchor = input.child ? (retention?.load() ?? null) : await window.harness!.getReadingAnchor(input)
          if (current.current !== reader) return
          if (anchor && !anchor.following) await load({ kind: 'anchor', anchor })
          else await load({ kind: 'latest' })
        } catch {
          if (current.current === reader) await load({ kind: 'latest' })
        }
      })()
    return (): void => {
      save()
      reader.request++
      reader.ready = false
      clearTimeout(saveTimer.current)
      cancelAnimationFrame(frame.current ?? 0)
    }
    // The key includes all authority; task head changes within a conversation preserve the reading seat.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled])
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
    reader.view = mergeHistoryPage(reader.view, details)
    setState((state) => ({ ...state, view: reader.view }))
    // Details already carry the current task revision and authorization fingerprint.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [details, key, input.taskId])
  useEffect((): void => {
    const reader = current.current
    if (!enabled || !reader.ready || state.busy || reader.revision === revision) return
    reader.revision = revision
    void load({ kind: 'refresh' })
    // Revision refreshes share the paging owner and preserve the user's reading position.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, revision, state.busy])
  useLayoutEffect(land)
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
    busy: state.busy,
    error: state.error,
    following: state.following,
    expansion: state.key === key ? (state.expansion ?? null) : null,
    /** A real reader scroll owns follow intent; layout compensation does not. */
    scroll: (): void => {
      const reader = current.current,
        node = viewport.current
      if (!node || !node.clientHeight || !reader.ready || reader.programmatic) return
      reader.landing = null
      reader.following = !reader.view?.page?.hasLater && node.scrollHeight - node.scrollTop - node.clientHeight < 24
      reader.anchor = capture()
      setState((state) => ({ ...state, following: reader.following }))
      clearTimeout(saveTimer.current)
      saveTimer.current = setTimeout(save, 500)
    },
    /** Explicit history interaction releases tail ownership before content changes height. */
    pause: (): void => {
      current.current.following = false
      current.current.anchor = capture()
      setState((state) => ({ ...state, following: false }))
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
