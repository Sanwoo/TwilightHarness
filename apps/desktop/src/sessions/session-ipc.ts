import {
  sessionMethodChannels,
  sessionInputs,
  sessionOutputs,
  copyMessageChannel,
  CopyMessageInput,
  parseDto,
  ConversationHistoryInput,
  ConversationContentInput,
  ConversationContentSchema,
  TaskConversationSchema,
  conversationHistoryChannel,
  conversationContentChannel,
  ReadingAnchorInput,
  readingAnchorChannel,
  saveReadingAnchorChannel,
  type ReadingAnchor,
  type TaskConversationView,
  type ConversationContent,
} from '@workspace/shared'
import { readConversationTask } from './history-pin.ts'
import { createIpcRegistration } from '../ipc/ipc-registration.ts'
import type { createConversationHistory } from './conversation-history.ts'
import { listSessions, createSession, manageSession, forkSession } from './session-manager.ts'
import { createSessionSearch } from './session-search.ts'
import { localErrorMessage } from '../storage/local-error.ts'
import { clipboard, ipcMain, type BrowserWindow } from 'electron'
import type { ProfileController } from '../app/profile-controller.ts'

export const registerSessionIpc = (controller: ProfileController, window: BrowserWindow, url: string, history: ReturnType<typeof createConversationHistory>): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  const search = createSessionSearch()
  registration.input(sessionMethodChannels.listSessions, sessionInputs.listSessions, (input) =>
    controller.use(async (resources) => parseDto(sessionOutputs.listSessions, await listSessions(resources, input))),
  )
  registration.input(sessionMethodChannels.createSession, sessionInputs.createSession, async (input) => {
    try {
      return await controller.use(async (resources) => parseDto(sessionOutputs.createSession, await createSession(resources, input)))
    } catch (error: unknown) {
      throw new Error(localErrorMessage(error, '新会话未创建，请刷新工作区并检查本机存储后重试。原选择和草稿已保留。'), { cause: error })
    }
  })
  registration.input(sessionMethodChannels.manageSession, sessionInputs.manageSession, (input) =>
    controller.use(async (resources) => parseDto(sessionOutputs.manageSession, await manageSession(resources, input))),
  )
  registration.input(sessionMethodChannels.forkSession, sessionInputs.forkSession, (input) =>
    controller.use(async (resources) => parseDto(sessionOutputs.forkSession, await forkSession(resources, input))),
  )
  registration.input(sessionMethodChannels.searchSessions, sessionInputs.searchSessions, (input) =>
    controller.use(async (resources) => parseDto(sessionOutputs.searchSessions, await search(resources, input))),
  )
  registration.input(readingAnchorChannel, ConversationHistoryInput, async (input): Promise<ReadingAnchor | null> =>
    controller.use((resources): ReadingAnchor | null => {
      if (input.child) return null // Child readers retain their own in-window seat; never overwrite the parent anchor.
      readConversationTask(resources, input)
      return resources.loadPreferences(input).preferences.reading?.find((anchor): boolean => anchor.projectId === input.projectId && anchor.conversationId === input.conversationId) ?? null
    }),
  )
  registration.input(saveReadingAnchorChannel, ReadingAnchorInput, async (input): Promise<void> =>
    controller.use(async (resources): Promise<void> => {
      readConversationTask(resources, input.anchor)
      const saved = resources.loadPreferences(input)
      await resources.savePreferences({ ...resources.scope, expectedRevision: saved.revision, preferences: saved.preferences }, input.anchor)
    }),
  )
  registration.input(conversationHistoryChannel, ConversationHistoryInput, async (input): Promise<TaskConversationView> =>
    controller.use((resources): TaskConversationView => parseDto(TaskConversationSchema, history.page(resources, input))),
  )
  registration.input(conversationContentChannel, ConversationContentInput, async (input): Promise<ConversationContent> =>
    controller.use((resources): ConversationContent => parseDto(ConversationContentSchema, history.content(resources, input))),
  )
  registration.input(copyMessageChannel, CopyMessageInput, (input): Promise<void> => clipboard.writeText(input.text))
  return registration.dispose
}
