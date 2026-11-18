import { resourceKey, type ResourceLayout, type ResourceScope } from '@workspace/shared/resources'
import { flushSync } from 'react-dom'
import { changeResourceLayout, resourceSessionKey, useResourceState } from './resource-state.ts'

export const transitionConversation = (change: () => void): void => {
  if (typeof document.startViewTransition === 'function' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    document.startViewTransition(() => flushSync(change))
  } else change()
}

export const activeChildOpener = (layout?: ResourceLayout): string | null => (layout?.tabs.some((tab) => tab.kind === 'subagent' && resourceKey(tab) === layout.active) ? layout.active : null)

export const returnToConversation = (scope: ResourceScope): void => {
  const key = resourceSessionKey(scope)
  const opener = activeChildOpener(useResourceState.getState().sessions[key]?.layout)
  const close = (): void => {
    changeResourceLayout(key, { mode: 'hidden' })
    requestAnimationFrame(() => {
      const parent = document.querySelector<HTMLElement>(`[data-conversation-key="${CSS.escape(key)}"]`)
      const trigger = opener ? parent?.querySelector<HTMLElement>(`[data-child-opener="${CSS.escape(opener)}"]`) : null
      const target = trigger?.checkVisibility() ? trigger : opener ? parent?.querySelector<HTMLElement>('.conversation-scroll') : null
      const focus = target ?? document.getElementById('results-trigger')
      focus?.focus({ preventScroll: true })
    })
  }
  if (opener) transitionConversation(close)
  else close()
}
