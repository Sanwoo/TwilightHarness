import type { TeamAddress } from '@workspace/shared/tasks'
import type { ReactElement } from 'react'
import { useResourceAccess } from '../resources/resource-catalog.ts'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { useAgentTeamPanel } from './agent-team-controller.ts'
import { TeamMembersSection, TeamTaskBoard } from './agent-team-sections.tsx'

/** Only authoritative rereads publish state; identity and request order discard late replies. */
export const AgentTeam = (address: TeamAddress): ReactElement => {
  const access = useResourceAccess(address.projectId)
  return <AgentTeamPanel key={JSON.stringify([address.scopeId, address.generation, address.projectId, address.conversationId, access])} {...address} access={access} />
}

const AgentTeamPanel = ({ scopeId, generation, projectId, conversationId, access }: TeamAddress & { access: string }): ReactElement => {
  const address = { scopeId, generation, projectId, conversationId }
  const { creation, newTask, reading, mutation, selected, setSelected, view, task, disabled } = useAgentTeamPanel(address, access)
  const { error, setError, receipt, pending, act } = mutation
  const { refresh } = reading
  return (
    <section aria-label="Agent Teams" className="agent-team flex min-w-0 flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-medium">团队与任务板{view ? ` · r${view.revision}` : ''}</h3>
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => {
            setError('')
            refresh()
          }}
        >
          刷新团队
        </Button>
      </div>
      {error ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {receipt ? (
        <p role="status" className="text-sm break-words">
          {receipt.message}
          {view && view.revision > receipt.revision ? `（回执 r${receipt.revision}；团队已更新至 r${view.revision}，请以当前详情为准。）` : ''}
        </p>
      ) : null}
      {!view ? (
        <Skeleton className="h-20 w-full" />
      ) : (
        <>
          {view.reason ? (
            <Alert>
              <AlertDescription>{view.reason}</AlertDescription>
            </Alert>
          ) : null}
          <TeamMembersSection address={address} view={view} disabled={disabled} act={act} creation={creation} />
          <TeamTaskBoard address={address} view={view} task={task} disabled={disabled} act={act} selected={selected} onSelect={setSelected} draft={newTask} />
        </>
      )}
    </section>
  )
}
