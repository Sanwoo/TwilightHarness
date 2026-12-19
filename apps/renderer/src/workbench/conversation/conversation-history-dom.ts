/** DOM geometry, anchor persistence and landing helpers for the conversation history controller. */

import type { ReadingAnchor } from '@workspace/shared/shell'
import { captureReadingAnchor } from './conversation-history-anchor.ts'
import type { ReaderRuntime } from './conversation-history-model.ts'
import { scrollFollowsTail } from './conversation-history-reader.ts'
import { desktopClient } from '../../app/clients/sessions.ts'

/** Publish a new snapshot to every registered subscriber. */
export const emitSnapshot = (runtime: ReaderRuntime, next: ReaderRuntime['snapshot']): void => {
  runtime.snapshot = next
  runtime.listeners.forEach((listener) => listener())
}

/** Capture the first visible stable message using the shared message-index cache. */
export const captureAnchor = (runtime: ReaderRuntime): ReadingAnchor | null =>
  captureReadingAnchor({
    viewport: runtime.viewport,
    messages: runtime.model.view?.messages,
    index: runtime.messageIndex,
    input: runtime.model.input,
    following: runtime.model.following,
  })

/** Flush only IDs and geometry through the scoped preference bridge; failures remain visible. */
export const saveAnchor = (runtime: ReaderRuntime): void => {
  clearTimeout(runtime.saveTimer)
  const reader = runtime.model
  const anchor = reader.anchor
  if (anchor && reader.input.child) reader.retention?.save(anchor)
  if (anchor && reader.enabled && !reader.input.child)
    void desktopClient.saveReadingAnchor({ scopeId: reader.input.scopeId, generation: reader.input.generation, anchor }).catch((): void => {
      if (runtime.model === reader) emitSnapshot(runtime, { ...runtime.snapshot, error: '阅读位置保存失败；当前阅读位置仍保留。' })
    })
}

/** Scroll and layout notifications share one geometry read per animation frame. */
export const scheduleCapture = (runtime: ReaderRuntime): void => {
  if (runtime.frame !== undefined) return
  runtime.frame = requestAnimationFrame((): void => {
    runtime.frame = undefined
    runtime.scrollPending = false
    const reader = runtime.model
    reader.programmatic = false
    reader.anchor = captureAnchor(runtime) ?? reader.anchor
    clearTimeout(runtime.saveTimer)
    runtime.saveTimer = setTimeout(() => saveAnchor(runtime), 500)
  })
}

/** Restore the semantic landing anchor; false aborts compensation for incomplete expanded messages. */
const applyLandingAnchor = (runtime: ReaderRuntime, node: HTMLDivElement, reader: ReaderRuntime['model']): boolean => {
  const anchor = reader.landing ?? reader.anchor
  if (!anchor) return true
  const message = node.querySelector<HTMLElement>(`[data-turn-task="${CSS.escape(anchor.taskId)}"] [data-message-id="${CSS.escape(anchor.messageId)}"]`)
  if (!message) return true
  // Restore the full-message geometry before applying an offset saved inside expanded Markdown.
  const truncated = reader.view?.messages.find((entry): boolean => entry.id === anchor.messageId && entry.taskId === anchor.taskId)?.truncated
  if (anchor.expanded && truncated && !message.querySelector('[data-message-complete="true"]')) {
    reader.programmatic = false
    return false
  }
  node.scrollTop += message.getBoundingClientRect().top - node.getBoundingClientRect().top - anchor.offset
  if (reader.landing) message.focus({ preventScroll: true })
  reader.landing = null
  return true
}

/** Keep browser anchoring and our semantic anchoring from applying the same compensation twice. */
export const landViewport = (runtime: ReaderRuntime): void => {
  const node = runtime.viewport
  const reader = runtime.model
  if (!node || !node.clientHeight || !reader.ready || !reader.visible || runtime.scrollPending) return
  reader.programmatic = true
  if (reader.following && !window.getSelection()?.toString()) node.scrollTop = node.scrollHeight
  else if (!applyLandingAnchor(runtime, node, reader)) return
  scheduleCapture(runtime)
}

/** Capture a pending passive scroll anchor before DOM removal or layout changes. */
export const capturePendingAnchor = (runtime: ReaderRuntime): void => {
  if (runtime.scrollPending) runtime.model.anchor = captureAnchor(runtime) ?? runtime.model.anchor
}

/** Update follow intent from viewport geometry and schedule one geometry capture. */
export const scrollViewport = (runtime: ReaderRuntime): void => {
  const reader = runtime.model
  const node = runtime.viewport
  if (!node || !node.clientHeight || !reader.ready || reader.programmatic) return
  reader.landing = null
  runtime.scrollPending = true
  const following = scrollFollowsTail(node, !!reader.view?.page?.hasLater)
  if (reader.following !== following) {
    reader.following = following
    emitSnapshot(runtime, { ...runtime.snapshot, following })
  }
  scheduleCapture(runtime)
}

/** Release explicit tail following and capture the current anchor. */
export const pauseFollowing = (runtime: ReaderRuntime): void => {
  if (runtime.model.following) {
    runtime.model.following = false
    emitSnapshot(runtime, { ...runtime.snapshot, following: false })
  }
  runtime.model.anchor = captureAnchor(runtime)
}
