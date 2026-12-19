import { desktopClient } from '../../app/clients/sessions.ts'
import { useEffect, useRef, type ReactElement, type RefObject } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { ConversationTurnDisplay } from '@workspace/shared/resources'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { useLocalView } from '../../app/local-state.ts'
import { useReadingVisible } from '../../hooks/reading-visibility.ts'
import { isPageVisible } from '../../hooks/use-page-visible.ts'
import { refreshWorkbench, useWorkbench } from '../workbench-state.ts'

// Route remounts share an in-flight acknowledgement until the returned directory is published.
const pendingCompletions = new Set<string>()

/** A completion is read only after its persisted reply's end reaches the visible reading viewport. */
export const ConversationReadMarker = ({
  scope,
  conversationId,
  turn,
  viewport,
}: {
  scope: LocalScopeInput
  conversationId: string
  turn: ConversationTurnDisplay
  viewport: RefObject<HTMLDivElement | null>
}): ReactElement => {
  const visible = useReadingVisible()
  const marker = useRef<HTMLDivElement>(null)
  const submitted = useRef(new Set<string>())
  const { entry, revision } = useWorkbench(
    useShallow((state) => ({
      entry: state.snapshot?.scopeId === scope.scopeId && state.snapshot.generation === scope.generation ? state.snapshot.sessions.entries.find((entry) => entry.id === conversationId) : undefined,
      revision: state.snapshot?.sessions.revision,
    })),
  )
  const completion = entry?.unread && entry.taskId === turn.taskId && entry.taskVersion === turn.taskVersion && turn.phase === 'completed' ? entry.completion : ''
  const { scopeId, generation } = scope
  useEffect(() => {
    const node = marker.current,
      root = viewport.current
    if (!visible || !completion || !node || !root || revision === undefined) return
    const key = JSON.stringify([scopeId, generation, conversationId, completion])
    const observer = new IntersectionObserver(
      (entries) => {
        if (!isPageVisible() || pendingCompletions.has(key) || submitted.current.has(key) || !entries.some((entry) => entry.isIntersecting && entry.intersectionRatio === 1)) return
        submitted.current.add(key)
        pendingCompletions.add(key)
        void desktopClient
          .manageSession({ scopeId, generation, revision, action: { kind: 'seen', id: conversationId, completion } })
          .then(async (sessions): Promise<void> => {
            const local = useLocalView.getState().snapshot
            if (local?.scopeId !== scopeId || local.generation !== generation) return
            useWorkbench.setState((state) =>
              state.snapshot?.scopeId === scopeId && state.snapshot.generation === generation && sessions.revision >= state.snapshot.sessions.revision
                ? { snapshot: { ...state.snapshot, sessions } }
                : state,
            )
            await refreshWorkbench({ scopeId, generation })
          })
          .catch((): void => {
            submitted.current.delete(key)
          })
          .finally((): void => {
            pendingCompletions.delete(key)
          })
      },
      { root, threshold: 1 },
    )
    observer.observe(node)
    return (): void => observer.disconnect()
  }, [visible, completion, scopeId, generation, conversationId, revision, viewport])
  return <div ref={marker} aria-hidden="true" className="h-px" />
}
