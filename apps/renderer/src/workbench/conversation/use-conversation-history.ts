import { useReadingVisible } from '../../hooks/reading-visibility.ts'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import type { ConversationHistoryRequest, TaskConversationView } from '@workspace/shared/resources'
import type { ReadingAnchor } from '@workspace/shared/shell'
import { createConversationReaderController, type ConversationReaderController, type ReaderSnapshot } from './conversation-history-controller.ts'
import { historyReaderKey } from './conversation-history-reader.ts'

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

interface UseConversationHistoryParams {
  input: ConversationHistoryRequest
  access: string
  details?: TaskConversationView | undefined
  /** False removes the readable view; visibility only pauses its reads. */
  enabled?: boolean | undefined
  revision?: number | undefined
  retention?: { load: () => ReadingAnchor | null; save: (anchor: ReadingAnchor) => void } | undefined
  /** Retain this reading position while its panel is hidden. */
  visible?: boolean | undefined
}

/** Own one authorized reading window, compensating stable message geometry across prepend, resize and live appends. */
export const useConversationHistory = (params: UseConversationHistoryParams): Reader => {
  const { input, access, details, enabled: enabledInput, revision, retention, visible: selectedInput } = params
  const enabled = enabledInput === undefined ? true : enabledInput
  const selected = selectedInput === undefined ? true : selectedInput
  const panelVisible = useReadingVisible()
  const visible = selected && panelVisible
  const key = historyReaderKey(input, access)
  const viewport = useRef<HTMLDivElement>(null)
  const [controller] = useState<ConversationReaderController>(() => createConversationReaderController({ initialKey: key, initialEnabled: enabled }))
  const state: ReaderSnapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
  useLayoutEffect((): void => controller.setViewport(viewport.current))
  const startReader = useEffectEvent((): void => controller.start({ key, input, enabled, visible, revision, retention }))
  useEffect((): (() => void) => {
    startReader()
    return (): void => controller.stop()
    // The key includes all authority; task head changes within a conversation preserve the reading seat.
  }, [controller, key, enabled])
  const attachVisibility = useEffectEvent((): (() => void) | undefined => controller.attachVisibility({ key, input, enabled, visible, revision, retention }))
  // Visibility pauses the reader without retiring its authorized view or anchor.
  useEffect(() => attachVisibility(), [controller, key, enabled, visible])
  const syncDetails = useEffectEvent((): void => controller.syncDetails({ key, input, details, visible }))
  useEffect((): void => {
    syncDetails()
    // Details already carry the current task revision and authorization fingerprint.
  }, [controller, details, key, input.taskId, visible])
  useEffect((): void => {
    controller.refreshRevision({ key, enabled, visible, revision })
    // Revision refreshes share the paging owner and preserve the user's reading position.
  }, [controller, key, enabled, visible, revision, state.busy])
  // Draft edits do not change history geometry; ResizeObserver handles real content and viewport resizes.
  useLayoutEffect((): void => controller.land(), [controller, key, enabled, visible, state.view, state.busy, state.following, state.expansion])
  useLayoutEffect(
    () => (): void => {
      // Capture a last scroll before DOM removal; passive cleanup persists this same scoped anchor.
      controller.capturePending()
    },
    [controller, key],
  )
  useEffect((): (() => void) => {
    const observer = new ResizeObserver((): void => controller.land())
    if (viewport.current) observer.observe(viewport.current)
    if (viewport.current?.firstElementChild) observer.observe(viewport.current.firstElementChild)
    return (): void => observer.disconnect()
  }, [controller, key])
  return {
    viewport,
    conversation: enabled && state.key === key ? state.view : undefined,
    busy: state.busy && visible,
    error: state.error,
    following: state.following,
    expansion: state.key === key ? (state.expansion ?? null) : null,
    /** A real reader scroll owns follow intent; layout compensation does not. */
    scroll: (): void => controller.scroll(),
    /** Explicit history interaction releases tail ownership before content changes height. */
    pause: (): void => controller.pause(),
    older: (): void => controller.older(),
    newer: (): void => controller.newer(),
    latest: (): void => controller.latest(),
    navigate: (taskId: string): void => controller.navigate(taskId),
    retry: (): void => controller.retry(),
  }
}
