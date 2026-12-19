/** Team reading, mutation and draft controller hooks for the agent team panel. */
import type { TeamAction, TeamAddress, TeamReceipt, TeamView } from '@workspace/shared/tasks'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { localQueries, refreshLocalQuery, useLocalQuery } from '../../app/query-client.ts'
import { usePageVisible } from '../../hooks/use-page-visible.ts'
import { createSessionDraft } from '../../app/session-draft.ts'
import { desktopClient } from '../../app/clients/sessions.ts'

const creationDrafts = createSessionDraft<{ name: string; description: string; prompt: string }>()
const newTaskDrafts = createSessionDraft<{ subject: string; description: string; scopes: string }>()

interface TeamGuard {
  mounted: { current: boolean }
  currentIdentity: { current: string }
  identity: string
}

const useTeamReading = ({ scopeId, generation, projectId, conversationId, access }: TeamAddress & { access: string }) => {
  const visible = usePageVisible()
  const queryKey = ['team', scopeId, generation, projectId, conversationId, access]
  const reading = useLocalQuery({
    queryKey,
    enabled: visible,
    read: async (): Promise<TeamView> => {
      const next = await desktopClient.getTeam({ scopeId, generation, projectId, conversationId })
      if (next.id !== conversationId) throw new Error('团队身份已变化，请刷新。')
      const current = localQueries.getQueryData<TeamView>(queryKey)
      return current && current.revision > next.revision ? current : next
    },
  })
  const refresh = (): void => {
    const query = localQueries.getQueryCache().find({ queryKey, exact: true })
    if (query) refreshLocalQuery(query)
  }
  const refreshQuery = useEffectEvent(refresh)
  const mounted = useRef(false)
  const identity = JSON.stringify(queryKey)
  const currentIdentity = useRef(identity)
  useLayoutEffect((): void => {
    currentIdentity.current = identity
  }, [identity])
  useEffect(() => {
    mounted.current = true
    const unsubscribe = visible ? desktopClient.onTeamChanged(refreshQuery) : undefined
    return () => {
      mounted.current = false
      unsubscribe?.()
    }
  }, [scopeId, generation, projectId, conversationId, access, visible])
  return { reading, refresh, guard: { mounted, currentIdentity, identity } }
}

type TeamReading = ReturnType<typeof useTeamReading>

const useTeamMutation = ({ scopeId, generation, projectId, conversationId }: TeamAddress, reading: TeamReading, guard: TeamGuard) => {
  const [operationError, setError] = useState('')
  const error = operationError || (reading.reading.isError ? (reading.reading.error instanceof Error ? reading.reading.error.message : '团队读取失败。') : '')
  const [receipt, setReceipt] = useState<TeamReceipt | null>(null)
  const [pending, setPending] = useState(false)
  const act = async (action: TeamAction): Promise<TeamReceipt | null> => {
    setPending(true)
    setError('')
    setReceipt(null)
    try {
      const result = await desktopClient.actOnTeam({ scopeId, generation, projectId, conversationId, action })
      if (!guard.mounted.current || guard.currentIdentity.current !== guard.identity || result.teamId !== conversationId) return null
      setReceipt(result)
      return result
    } catch (error: unknown) {
      if (guard.mounted.current && guard.currentIdentity.current === guard.identity) setError(error instanceof Error ? error.message : '操作未确认，请刷新核对。')
      return null
    } finally {
      if (guard.mounted.current && guard.currentIdentity.current === guard.identity) {
        await reading.reading.refetch()
        if (guard.mounted.current && guard.currentIdentity.current === guard.identity) setPending(false)
      }
    }
  }
  return { error, setError, receipt, pending, act }
}

/** Bind retained team drafts, authoritative rereads and revision-scoped mutations to one address. */
export const useAgentTeamPanel = (address: TeamAddress, access: string) => {
  const draftIdentity = JSON.stringify([address.projectId, address.conversationId])
  const creation = creationDrafts.useDraft(address, draftIdentity, { name: '', description: '', prompt: '' })
  const newTask = newTaskDrafts.useDraft(address, draftIdentity, { subject: '', description: '', scopes: '' })
  const reading = useTeamReading({ ...address, access })
  const mutation = useTeamMutation(address, reading, reading.guard)
  const [selected, setSelected] = useState('')
  const view = reading.reading.data
  const task = view?.tasks.find((task) => task.id === selected)
  const disabled = mutation.pending || !view?.mutable
  return { creation, newTask, reading, mutation, selected, setSelected, view, task, disabled }
}
