/**
 * Forge service facade: profile-scoped observation leases, explicit PR actions and host checks.
 * Profile-owned observations have leases; only binding and explicit action facts enter the Session journal.
 */
import type { ForgeAction, ForgeBind, ForgeDiff, ForgeFileRequest, ForgeScope, ForgeText, ForgeView } from '@workspace/shared/capabilities'
import { createChangeNotifier } from '@workspace/shared/common'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import { createForgeRunner, type ForgeRunner } from './forge-cli.ts'
import { createGitHubProvider } from './forge-github.ts'
import { bindForge, diffForge, fileForge, performForgeAction } from './forge-service-actions.ts'
import { closeForge, createForgePoller } from './forge-service-poller.ts'
import type { ForgeResources, ForgeRuntime } from './forge-service-context.ts'

/** Public Forge capability surface for one Profile's live conversations. */
export interface Forge {
  watch: (input: ForgeScope & { watchId: string; active: boolean }) => Promise<ForgeView>
  refresh: (input: ForgeScope) => Promise<ForgeView>
  bind: (input: ForgeBind) => Promise<ForgeView>
  diff: (input: ForgeScope & { bindingId: string; headSha: string }) => Promise<ForgeDiff>
  file: (input: ForgeFileRequest) => Promise<ForgeText>
  act: (input: ForgeAction) => Promise<ForgeView>
  subscribe: (listener: () => void) => () => void
  close: () => Promise<void>
}

/** Create a Profile-owned Forge service backed by the host process runner. */
export const createForge = (resources: ForgeResources, host: ProcessHost, runner: ForgeRunner = createForgeRunner(host)): Forge => {
  const runtime: ForgeRuntime = {
    resources,
    provider: createGitHubProvider(runner),
    abort: new AbortController(),
    observations: new Map(),
    actions: new Map(),
    listeners: createChangeNotifier(),
  }
  const poller = createForgePoller(runtime)
  return {
    subscribe: runtime.listeners.subscribe,
    watch: (input) => poller.watch(input),
    refresh: (input) => poller.refresh(input),
    bind: (input) => bindForge(runtime, poller, input),
    diff: (input) => diffForge(runtime, input),
    file: (input) => fileForge(runtime, input),
    act: (input) => performForgeAction(runtime, poller, input),
    close: () => closeForge(runtime, poller),
  }
}
