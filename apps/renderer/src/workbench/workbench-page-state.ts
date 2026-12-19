/** Workspace home selection, session creation and resource-layout state. */

import { useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useLocalView } from '../app/local-state.ts'
import { usePreferencesReady, usePreferenceView } from '../settings/preferences.ts'
import { changeResourceLayout, loadResourceSession, resourceSessionKey, useResourceState } from './resources/resource-state.ts'
import { returnToConversation } from './resources/conversation-navigation.ts'
import { newConversation, useWorkspaceShell } from './workspace-shell.ts'
import { resolveWorkbenchSelection, useWorkbench } from './workbench-state.ts'

const useHomeWorkbenchState = () => {
  const selection = useWorkbench(useShallow((state) => ({ projectId: state.projectId, selectedProjectId: resolveWorkbenchSelection(state.snapshot, state)?.projectId })))
  const local = useLocalView(
    useShallow((state) => {
      const snapshot = state.snapshot
      return snapshot
        ? {
            scopeId: snapshot.scopeId,
            generation: snapshot.generation,
            project: snapshot.projects.find((item) => item.id === selection.projectId) ?? snapshot.projects.find((item) => item.id === selection.selectedProjectId) ?? snapshot.projects[0],
          }
        : null
    }),
  )
  const error = useLocalView((state) => state.error)
  const projectOpen = useWorkspaceShell((state) => state.projectOpen)
  const ready = usePreferencesReady()
  const density = usePreferenceView((state) => state.preferences.density)
  const { creating, sessionId, sessionError } = useWorkspaceShell(useShallow((state) => ({ creating: state.creating, sessionId: state.sessionId, sessionError: state.sessionError })))
  const view = useWorkbench(
    useShallow((state) => {
      const selected = resolveWorkbenchSelection(state.snapshot, state)
      const projectId = local?.project?.id
      const row = state.snapshot?.control?.tasks.find((item) => item.task.task_id === selected?.taskId && item.task.project_id === projectId)
      return {
        projectId,
        row,
        title: row ? state.titles[row.task.task_id] : undefined,
        connected: state.snapshot?.connected ?? false,
        error: state.error,
        session: state.snapshot?.sessions.entries.find((entry) => entry.id === sessionId),
        conversationId: row
          ? (state.snapshot?.sessions.entries.find((entry) => entry.taskId === row.task.task_id || entry.rootTaskId === row.task.task_id)?.id ?? row.task.conversation?.id ?? row.task.task_id)
          : '',
      }
    }),
  )
  const { row, session, conversationId } = view
  return { local, error, projectOpen, ready, density, creating, sessionId, sessionError, view, row, session, conversationId }
}

const useHomeSessionCreation = ({
  scopeId,
  generation,
  projectId,
  ready,
  creating,
  sessionId,
  projectOpen,
}: Pick<ReturnType<typeof useHomeWorkbenchState>, 'ready' | 'creating' | 'sessionId' | 'projectOpen'> & {
  scopeId: string | undefined
  generation: string | undefined
  projectId: string | undefined
}): void => {
  useEffect((): void => {
    if (scopeId && generation && projectId && ready && creating && !sessionId && !projectOpen) void newConversation(projectId)
  }, [scopeId, generation, projectId, ready, creating, sessionId, projectOpen])
}

interface HomeResourceOptions {
  scopeId: string | undefined
  generation: string | undefined
  row: ReturnType<typeof useHomeWorkbenchState>['row']
  conversationId: string
  newTask: boolean
}

const useHomeResourceState = ({ scopeId, generation, row, conversationId, newTask }: HomeResourceOptions) => {
  const taskProjectId = row?.task.project_id
  const taskId = row?.task.task_id
  const resourceScope = scopeId && generation && taskProjectId && taskId && !newTask ? { scopeId, generation, projectId: taskProjectId, conversationId, taskId } : null
  const sessionKey = resourceScope ? resourceSessionKey(resourceScope) : ''
  const { resourcesReady, resultsOpen, resourceError } = useResourceState(
    useShallow((state) => {
      const session = state.sessions[sessionKey]
      return {
        resourcesReady: session?.ready === true,
        resultsOpen: session?.ready === true && session.layout.mode !== 'hidden',
        resourceError: session?.layout.mode !== 'hidden' && session?.ready ? '' : session?.error,
      }
    }),
  )
  const [resourcesVisited, setResourcesVisited] = useState(false)
  if (resultsOpen && !resourcesVisited) setResourcesVisited(true)
  useEffect((): void => {
    if (scopeId && generation && taskProjectId && taskId && !newTask) void loadResourceSession({ scopeId, generation, projectId: taskProjectId, conversationId, taskId })
  }, [scopeId, generation, taskProjectId, taskId, conversationId, newTask])
  /** Hide without unmounting any open resource, and restore toolbar focus. */
  const closeResults = (): void => {
    if (resourceScope) returnToConversation(resourceScope)
  }
  return { taskProjectId, taskId, resourceScope, sessionKey, resourcesReady, resultsOpen, resourceError, resourcesVisited, closeResults }
}

/** Compose workspace selection, session creation, resource layout and details state. */
export const useHomePageController = () => {
  const state = useHomeWorkbenchState()
  const scope = state.local ? { scopeId: state.local.scopeId, generation: state.local.generation } : null
  const newTask = state.creating || !state.row
  const [detailsSession, setDetailsSession] = useState<string | null>(null)
  useHomeSessionCreation({
    scopeId: state.local?.scopeId,
    generation: state.local?.generation,
    projectId: state.local?.project?.id,
    ready: state.ready,
    creating: state.creating,
    sessionId: state.sessionId,
    projectOpen: state.projectOpen,
  })
  const resource = useHomeResourceState({ scopeId: state.local?.scopeId, generation: state.local?.generation, row: state.row, conversationId: state.conversationId, newTask })
  return { ...state, scope, newTask, ...resource, detailsSession, setDetailsSession, changeResourceLayout, loadResourceSession }
}

/** Complete controller state consumed by the workspace home page and sections. */
export type HomePageController = ReturnType<typeof useHomePageController>
