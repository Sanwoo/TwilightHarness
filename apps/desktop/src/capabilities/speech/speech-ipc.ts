import type { SpeechTask } from '@workspace/shared'
import { SpeechTaskInput, speechChannels, speechMethods } from '@workspace/shared/capabilities'
import { dialog, ipcMain, type BrowserWindow } from 'electron'
import type { ProfileController } from '../../app/profile-controller.ts'
import { createIpcRegistration } from '../../app/ipc/ipc-registration.ts'
import { checkChatScope } from '../../sessions/chat-service.ts'
import type { SpeechService } from './speech-service.ts'

/** Authorize the exact local editor before admission, keeping slow ASR outside the business commit queue. */
export const registerSpeechIpc = (speech: SpeechService, controller: ProfileController, window: BrowserWindow, url: string): (() => Promise<void>) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  const authorize = (input: SpeechTask): Promise<void> =>
    controller.use((resources): void => {
      checkChatScope(resources, input)
    })
  registration.method(speechMethods.getSpeechStatus, speech.status)
  registration.method(speechMethods.inspectSpeech, speech.inspect)
  registration.method(speechMethods.configureSpeech, speech.configure)
  registration.method(speechMethods.prepareSpeech, speech.prepare)
  registration.method(speechMethods.cancelSpeechPreparation, speech.cancelPreparation)
  registration.method(speechMethods.chooseSpeechDirectory, async (): Promise<string | null> => {
    const result = await dialog.showOpenDialog(window, { title: '选择 SenseVoice 离线资源目录', properties: ['openDirectory'] })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
  registration.input(speechChannels.wake, SpeechTaskInput, async (input): Promise<void> => {
    await authorize(input)
    await speech.wake(input.id)
  })
  registration.method(speechMethods.transcribeSpeech, async (input) => {
    await authorize(input)
    const result = await speech.transcribe(input)
    await authorize(input)
    return result
  })
  registration.input(speechChannels.cancel, SpeechTaskInput, async (input): Promise<void> => {
    // The authenticated window may retire its own work even after the source session is removed.
    await speech.cancel(input.id)
  })
  const suspend = (): void => {
    void speech.suspend().catch((): void => {})
  }
  const navigating = (details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>): void => {
    if (!details.isSameDocument && details.isMainFrame) suspend()
  }
  window.webContents.on('render-process-gone', suspend)
  window.webContents.on('did-start-navigation', navigating)
  window.webContents.on('destroyed', suspend)
  return async (): Promise<void> => {
    registration.dispose()
    window.webContents.removeListener('render-process-gone', suspend)
    window.webContents.removeListener('did-start-navigation', navigating)
    window.webContents.removeListener('destroyed', suspend)
    await speech.suspend()
  }
}
