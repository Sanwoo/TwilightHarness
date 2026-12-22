/**
 * Module: renderer/settings/model-settings-mutation
 * Responsibility: model settings mutation queue and error reset for provider save/remove/discover actions.
 * Boundary: wraps settings IPC operations with local snapshot refresh; no form state lives here.
 */
import { useMutation } from '@tanstack/react-query'
import { localQueries } from '../app/query-client.ts'
import { refreshLocalView } from '../app/local-state.ts'

/** Pending/error state for model mutations plus explicit error clearing when switching provider editors. */
export const useModelSettingsMutation = (): { pending: boolean; isError: boolean; error: Error | null; run: (action: () => Promise<unknown>) => void; clearError: () => void } => {
  const mutation = useMutation(
    {
      mutationFn: async (action: () => Promise<unknown>): Promise<void> => {
        await action()
        await refreshLocalView()
      },
      retry: false,
      networkMode: 'always',
    },
    localQueries,
  )
  return { pending: mutation.isPending, isError: mutation.isError, error: mutation.error as Error | null, run: mutation.mutate, clearError: (): void => mutation.reset() }
}
