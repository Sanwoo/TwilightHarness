import {
  forgeChannels,
  ForgeWatchInput,
  ForgeScopeSchema,
  ForgeBindInput,
  ForgeActionInput,
  ForgeReadInput,
  ForgeFileInput,
  ForgeViewSchema,
  ForgeDiffSchema,
  ForgeTextSchema,
  type ForgeBridge,
} from '@workspace/shared'
import { validatedInvoke, validatedSubscribe } from '../ipc/preload-invoke.ts'

export const forgeBridge: ForgeBridge = {
  watchForge: validatedInvoke(forgeChannels.watch, ForgeWatchInput, ForgeViewSchema),
  refreshForge: validatedInvoke(forgeChannels.refresh, ForgeScopeSchema, ForgeViewSchema),
  bindForge: validatedInvoke(forgeChannels.bind, ForgeBindInput, ForgeViewSchema),
  actForge: validatedInvoke(forgeChannels.act, ForgeActionInput, ForgeViewSchema),
  readForgeDiff: validatedInvoke(forgeChannels.diff, ForgeReadInput, ForgeDiffSchema),
  readForgeFile: validatedInvoke(forgeChannels.file, ForgeFileInput, ForgeTextSchema),
  onForgeChanged: validatedSubscribe(forgeChannels.changed, () => undefined),
}
