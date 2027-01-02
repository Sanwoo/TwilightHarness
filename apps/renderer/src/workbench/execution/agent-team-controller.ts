/** Team reading, mutation and draft controller hooks for the agent team panel. */
import type { TeamAction, TeamAddress, TeamReceipt, TeamView } from '@workspace/shared/tasks'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { localQueries, refreshLocalQuery, useLocalQuery } from '../../app/query-client.ts'
import { usePageVisible } from '../../hooks/use-page-visible.ts'
import { createSessionDraft } from '../../app/session-draft.ts'
import { desktopClient } from '../../app/clients/sessions.ts'
import { settleAsync } from '../../app/async-result.ts'
import { ipcErrorMessage } from '../../app/ipc-error.ts'

const teamTaskActionLabels: Record<Extract<TeamAction, { kind: 'update' }>['action'], string> = {
  claim: '认领任务',
  release: '释放任务',
  edit: '编辑任务',
  set_dependencies: '设置任务依赖',
  complete: '完成任务',
  reopen: '重新打开任务',
  reassign: '调整任务负责人',
  delete: '删除任务',
}

const teamActionLabel = (action: TeamAction): string => {
  if (action.kind === 'update') return teamTaskActionLabels[action.action]
  if (action.kind === 'spawn') return '创建队友'
  if (action.kind === 'create') return '创建团队任务'
  if (action.kind === 'message') return '发送团队消息'
  return '中断队友'
}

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
  const error = reading.reading.isError ? ipcErrorMessage(reading.reading.error, '团队状态读取失败，请刷新后重试。') : ''
  const [receipt, setReceipt] = useState<TeamReceipt | null>(null)
  const [pending, setPending] = useState(false)
  const act = async (action: TeamAction): Promise<TeamReceipt | null> => {
    setPending(true)
    setReceipt(null)
    const outcome = await settleAsync(() => desktopClient.actOnTeam({ scopeId, generation, projectId, conversationId, action }))
    const active = (): boolean => guard.mounted.current && guard.currentIdentity.current === guard.identity
    let result: TeamReceipt | null = null
    if (active()) {
      if (outcome.ok && outcome.value.teamId === conversationId) {
        setReceipt(outcome.value)
        result = outcome.value
      } else if (!outcome.ok) {
        toast.error(`${teamActionLabel(action)}失败：${ipcErrorMessage(outcome.error, '请刷新团队状态后重试。')}`, { id: `agent-team-operation:${conversationId}` })
      }
      await reading.reading.refetch()
      if (active()) setPending(false)
    }
    return result
  }
  return { error, receipt, pending, act }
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
