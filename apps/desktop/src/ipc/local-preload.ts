import { Type } from 'typebox'
import { validatedInvoke, validatedSubscribe, validatedNoInput } from './preload-invoke.ts'
import { localChannels, localInputs, localOutputs, windowVisibilityChannels, LocalNoticeSchema, parseDto, type LocalBridge } from '@workspace/shared'

/** Expose named operations only; generic IPC and storage methods stay inside this sandboxed module. */
export const localBridge: LocalBridge = {
  getWindowVisible: validatedNoInput(windowVisibilityChannels.read, Type.Boolean()),
  onWindowVisibility: validatedSubscribe(windowVisibilityChannels.changed, (value) => parseDto(Type.Boolean(), value)),
  /** Load an authenticated, credential-free projection. */
  getLocalSnapshot: validatedNoInput(localChannels.getLocalSnapshot, localOutputs.getLocalSnapshot),
  /** Replay bounded events after a confirmed sequence. */
  getLocalEvents: validatedInvoke(localChannels.getLocalEvents, localInputs.getLocalEvents, localOutputs.getLocalEvents),
  saveExecutionSettings: validatedInvoke(localChannels.saveExecutionSettings, localInputs.saveExecutionSettings, localOutputs.saveExecutionSettings),
  /** Create a project without accepting an ID or path. */
  createLocalProject: validatedInvoke(localChannels.createLocalProject, localInputs.createLocalProject, localOutputs.createLocalProject),
  /** Ask main to display the native folder chooser. */
  chooseDirectory: validatedInvoke(localChannels.chooseDirectory, localInputs.chooseDirectory, localOutputs.chooseDirectory),
  /** Import a main-issued directory grant. */
  importDirectory: validatedInvoke(localChannels.importDirectory, localInputs.importDirectory, localOutputs.importDirectory),
  /** Revoke a single owned directory grant. */
  revokeDirectory: validatedInvoke(localChannels.revokeDirectory, localInputs.revokeDirectory, localOutputs.revokeDirectory),
  /** Set independent permissions without transmitting content. */
  setLocalPermissions: validatedInvoke(localChannels.setLocalPermissions, localInputs.setLocalPermissions, localOutputs.setLocalPermissions),
  /** Save a project draft through a business operation. */
  saveDraft: validatedInvoke(localChannels.saveDraft, localInputs.saveDraft, localOutputs.saveDraft),
  /** Load only the finite scoped preference envelope. */
  loadUiPreferences: validatedInvoke(localChannels.loadUiPreferences, localInputs.loadUiPreferences, localOutputs.loadUiPreferences),
  /** Acknowledge a scoped preference commit only after main saves it. */
  saveUiPreferences: validatedInvoke(localChannels.saveUiPreferences, localInputs.saveUiPreferences, localOutputs.saveUiPreferences),
  /** Reset preferences without deleting files or choosing arbitrary storage keys. */
  resetUiPreferences: validatedInvoke(localChannels.resetUiPreferences, localInputs.resetUiPreferences, localOutputs.resetUiPreferences),
  /** Explicitly reconcile frozen stores with disk. */
  recoverLocalStorage: validatedInvoke(localChannels.recoverLocalStorage, localInputs.recoverLocalStorage, localOutputs.recoverLocalStorage),
  /** Strip Electron events and return precise subscription cleanup. */
  onLocalChange: validatedSubscribe(localChannels.changed, (value) => parseDto(LocalNoticeSchema, value)),
}
