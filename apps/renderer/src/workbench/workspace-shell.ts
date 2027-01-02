import { create } from 'zustand'
import type { SessionEntry } from '@workspace/shared/sessions'
import type { LocalSnapshot, OpenLocalProjectResult } from '@workspace/shared/shell'
import { runLocal, useLocalView } from '../app/local-state.ts'
import { selectWorkbench, useWorkbench, workbenchNavigation } from './workbench-state.ts'
import { getDesktopBridge } from '../app/clients/sessions.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'

interface WorkspaceShell {
  creating: boolean
  draft: string
  sessionId?: string | undefined
  creatingSession: boolean
  sessionError: string
}

export const useWorkspaceShell = create<WorkspaceShell>()((): WorkspaceShell => ({ creating: true, draft: '', creatingSession: false, sessionError: '' }))
export const openWorkspaceSession = (entry: SessionEntry, draft = ''): void => {
  selectWorkbench(entry.projectId, entry.taskId)
  useWorkspaceShell.setState({ creating: entry.draft, sessionId: entry.draft ? entry.id : undefined, draft, sessionError: '' })
}
export const openProjectFolder = async ({ openConversation = true }: { openConversation?: boolean } = {}): Promise<OpenLocalProjectResult | undefined> => {
  const local = useLocalView.getState().snapshot
  const bridge = getDesktopBridge()
  if (!local || !bridge) return undefined
  let result: OpenLocalProjectResult | undefined
  const applied = await runLocal(async (): Promise<LocalSnapshot> => {
    result = await bridge.openProjectFolder({ scopeId: local.scopeId, generation: local.generation, expectedRevision: local.revision })
    return result.snapshot
  })
  if (!applied || !result) return undefined
  if (openConversation && result.outcome !== 'cancelled' && result.projectId) await newConversation(result.projectId)
  return result
}
const flights = new Map<string, Promise<SessionEntry>>()
let intent = 0
/** Persist or reconnect the first eligible blank, then open its own retained draft. */
export const newConversation = async (projectId?: string): Promise<boolean> => {
  const local = useLocalView.getState().snapshot
  const view = useWorkbench.getState()
  const project = projectId ?? (view.projectId || local?.projects[0]?.id)
  if (!project) return false
  const bridge = getDesktopBridge()
  if (!local || !bridge) return false
  const token = ++intent
  const navigation = workbenchNavigation()
  const route = location.hash
  const initialDraft = useWorkspaceShell.getState().sessionId ? '' : useWorkspaceShell.getState().draft
  const scope = { scopeId: local.scopeId, generation: local.generation }
  const key = `${scope.scopeId}:${scope.generation}:${project}`
  const inScope = (): boolean => {
    const snapshot = useLocalView.getState().snapshot
    return snapshot?.scopeId === scope.scopeId && snapshot.generation === scope.generation
  }
  const current = (): boolean => token === intent && navigation === workbenchNavigation() && route === location.hash && inScope()
  useWorkspaceShell.setState({ creatingSession: true, sessionError: '' })
  let pending = flights.get(key)
  if (!pending) {
    pending = bridge
      .listSessions(scope)
      .catch((error: unknown): never => {
        throw new Error(`${ipcErrorMessage(error, '读取会话目录失败')}。请点击“新会话”重试；原选择和草稿已保留。`, { cause: error })
      })
      .then(async (directory): Promise<SessionEntry> => {
        if (!inScope()) throw new Error('会话所属工作区已变化，请重新打开工作区。')
        const candidate = directory.entries.find((entry) => entry.projectId === project && entry.blank && !entry.archived)
        return bridge.createSession({ ...scope, projectId: project, ...(candidate ? { sessionId: candidate.id } : {}) })
      })
    flights.set(key, pending)
    const finish = (): void => {
      if (flights.get(key) === pending) flights.delete(key)
    }
    void pending.then(finish, finish)
  }
  try {
    const entry = await pending
    if (!current()) return false
    openWorkspaceSession(entry, initialDraft)
    return true
  } catch (error: unknown) {
    if (current()) useWorkspaceShell.setState({ sessionError: ipcErrorMessage(error, '新会话未创建，请重试；原选择和草稿已保留。') })
    return false
  } finally {
    if (token === intent) useWorkspaceShell.setState({ creatingSession: false })
  }
}
