/**
 * Module: renderer/settings/model-settings-mutation
 * Responsibility: model settings mutation queue and error reset for provider save/remove/discover actions.
 * Boundary: wraps settings IPC operations with local snapshot refresh; no form state lives here.
 */
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { localQueries } from '../app/query-client.ts'
import { refreshLocalView } from '../app/local-state.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'

/** Pending mutation execution for model provider operations; failures surface as toast feedback. */
export const useModelSettingsMutation = (): { pending: boolean; run: (action: () => Promise<unknown>) => void } => {
  const mutation = useMutation(
    {
      mutationFn: async (action: () => Promise<unknown>): Promise<void> => {
        await action()
        await refreshLocalView()
      },
      onError: (error: unknown): void => {
        const message = ipcErrorMessage(error, '')
        // Cancelling the native confirmation is a normal outcome, not a failed operation.
        if (message === '操作已取消。') return
        toast.error(message || '模型服务操作未完成，请检查模型配置后重试。', { id: 'model-settings-operation' })
      },
      retry: false,
      networkMode: 'always',
    },
    localQueries,
  )
  return { pending: mutation.isPending, run: mutation.mutate }
}
