import { type ReadingAnchor } from '@workspace/shared/shell'
import { workbenchMethods, type ConversationContent, type TaskConversationView } from '@workspace/shared/resources'
import { sessionMethods } from '@workspace/shared/sessions'
import { clipboard, ipcMain, type BrowserWindow } from 'electron'
import type { ProfileController } from '../app/profile-controller.ts'
import { createIpcRegistration } from '../app/ipc/ipc-registration.ts'
import { localErrorMessage } from '../storage/local-error.ts'
import { createConversationHistory } from './conversation-history.ts'
import { readConversationTask } from './history-pin.ts'
import { createSession, forkSession, listSessions, manageSession } from './session-manager.ts'
import { createSessionSearch } from './session-search.ts'

export const registerSessionIpc = (controller: ProfileController, window: BrowserWindow, url: string, history: ReturnType<typeof createConversationHistory>): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  // Directory-wide searches must not evict indexes backing the reader's active cursors.
  const searchHistory = createConversationHistory()
  const search = createSessionSearch(searchHistory.search)
  registration.method(sessionMethods.listSessions, (input) => controller.use((resources) => listSessions(resources, input)))
  registration.method(sessionMethods.createSession, async (input) => {
    try {
      return await controller.use((resources) => createSession(resources, input))
    } catch (error: unknown) {
      throw new Error(localErrorMessage(error, '新会话未创建，请刷新工作区并检查本机存储后重试。原选择和草稿已保留。'), { cause: error })
    }
  })
  registration.method(sessionMethods.manageSession, (input) => controller.use((resources) => manageSession(resources, input)))
  registration.method(sessionMethods.forkSession, (input) => controller.use((resources) => forkSession(resources, input)))
  registration.method(sessionMethods.searchSessions, (input) => controller.use((resources) => search.search(resources, input)))
  registration.method(workbenchMethods.getReadingAnchor, async (input): Promise<ReadingAnchor | null> =>
    controller.use((resources): ReadingAnchor | null => {
      if (input.child) return null // Child readers retain their own in-window seat; never overwrite the parent anchor.
      readConversationTask(resources, input)
      return resources.loadPreferences(input).preferences.reading?.find((anchor): boolean => anchor.projectId === input.projectId && anchor.conversationId === input.conversationId) ?? null
    }),
  )
  registration.method(workbenchMethods.saveReadingAnchor, async (input): Promise<void> =>
    controller.use(async (resources): Promise<void> => {
      readConversationTask(resources, input.anchor)
      const saved = resources.loadPreferences(input)
      await resources.savePreferences({ ...resources.scope, expectedRevision: saved.revision, preferences: saved.preferences }, input.anchor)
    }),
  )
  registration.method(workbenchMethods.getConversationHistory, async (input): Promise<TaskConversationView> => controller.use((resources): TaskConversationView => history.page(resources, input)))
  registration.method(workbenchMethods.getConversationContent, async (input): Promise<ConversationContent> => controller.use((resources): ConversationContent => history.content(resources, input)))
  registration.method(workbenchMethods.copyMessage, (input): Promise<void> => clipboard.writeText(input.text))
  return (): void => {
    registration.dispose()
    search.dispose()
    searchHistory.dispose()
  }
}
