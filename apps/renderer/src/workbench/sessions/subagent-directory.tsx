import type { TaskViewRow, TaskCommand } from '@workspace/shared/tasks'
import type { ConversationTurnDisplay } from '@workspace/shared/resources'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { ReactElement } from 'react'
import { SubagentDirectoryContent } from './subagent-directory-parts.tsx'

/** Open an actual child attempt in the existing resource tabs, leaving the parent's reading seat mounted. */
export const SubagentDirectory = ({
  scope,
  row,
  turn,
  disabled,
  send,
}: {
  scope: LocalScopeInput
  row: TaskViewRow
  turn: ConversationTurnDisplay
  disabled: boolean
  send: (action: TaskCommand['action']) => Promise<boolean>
}): ReactElement | null => <SubagentDirectoryContent scope={scope} row={row} turn={turn} disabled={disabled} send={send} />
