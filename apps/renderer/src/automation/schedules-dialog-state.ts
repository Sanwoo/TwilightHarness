/** Polling and mutation state helpers for the schedules dialog. */
import type { LocalScopeInput } from '@workspace/shared/shell'
import { type ScheduleDirectory } from '@workspace/shared/schedules'
import { useState } from 'react'
import { useVisiblePolling } from '../hooks/use-visible-polling.ts'
import { errorText } from './schedule-utils.ts'
import { desktopClient } from '../app/clients/automation.ts'

/** Read the scoped schedule directory and surface failures without clearing current rows. */
export const useSchedulesDirectory = (
  scope: LocalScopeInput,
  sessionId: string | undefined,
  projectId: string | undefined,
  revision: number,
): { directory: ScheduleDirectory | null; readError: string } => {
  const [directory, setDirectory] = useState<ScheduleDirectory | null>(null)
  const [readError, setReadError] = useState('')
  const { scopeId, generation } = scope
  useVisiblePolling(
    JSON.stringify([scopeId, generation, projectId, sessionId, revision]),
    1000,
    () => desktopClient.getSchedules({ scopeId, generation, ...(projectId ? { projectId } : {}), ...(sessionId ? { sessionId } : {}) }),
    (value): void => {
      setDirectory(value)
      setReadError('')
    },
    (error) => setReadError(errorText(error)),
    true,
  )
  return { directory, readError }
}

/** Serialize one schedule mutation and refresh the directory revision only after success. */
export const useScheduleMutations = () => {
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const mutate = async (operation: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await operation()
      setRevision((saved) => saved + 1)
    } catch (error: unknown) {
      setError(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  const refresh = (): void => setRevision((saved) => saved + 1)
  return { revision, busy, error, setError, mutate, refresh }
}
