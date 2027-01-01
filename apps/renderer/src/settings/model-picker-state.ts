/**
 * Module: renderer/settings/model-picker-state
 * Responsibility: model catalog refresh effects and model selection mutation state for the picker.
 * Boundary: owns picker IPC side effects; option rendering lives in model-picker-parts.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ModelSelection } from '@workspace/shared/capabilities'
import { acceptModelCatalogChange, refreshLocalView } from '../app/local-state.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { refreshWorkbench } from '../workbench/workbench-state.ts'
import { desktopClient } from '../app/clients/settings.ts'
import { settleAsync } from '../app/async-result.ts'

/** Pending state, error text and selection action returned by the model picker controller. */
export interface ModelSelectionChooser {
  error: string
  normalizeError: string
  pending: boolean
  clearNormalizeError: () => void
  select: (selection: ModelSelection) => void
  normalize: (selection: ModelSelection) => Promise<boolean>
}

const catalogRefreshTokens = new Map<string, number>()
let catalogRefreshSequence = 0

/** Request the latest remote catalog for each visible provider, reporting failures only for the newest request. */
export const refreshProviderCatalogs = (scopeId: string, generation: string, providerIds: string, onError?: () => void, onSuccess?: () => void): void => {
  const ids = providerIds.split('\n').filter(Boolean)
  if (!ids.length) return
  const key = JSON.stringify([scopeId, generation, providerIds])
  const token = ++catalogRefreshSequence
  catalogRefreshTokens.set(key, token)
  void Promise.allSettled(
    ids.map(async (providerId): Promise<void> => {
      acceptModelCatalogChange(await desktopClient.getModelCatalog({ scopeId, generation, providerId }))
    }),
  ).then((results): void => {
    if (catalogRefreshTokens.get(key) !== token) return
    catalogRefreshTokens.delete(key)
    if (results.some((result) => result.status === 'rejected')) onError?.()
    else onSuccess?.()
  })
}

export interface ModelCatalogRefreshState {
  error: string
  clearError: () => void
  refresh: (options?: { reportSuccess?: boolean }) => void
  successCount: number
}

/** Load provider catalogs whenever the visible provider set or profile scope changes, keeping stale responses from overwriting newer ones. */
export const useModelCatalogRefresh = (scopeId: string | undefined, generation: string | undefined, providerIds: string): ModelCatalogRefreshState => {
  const context = scopeId && generation !== undefined && providerIds ? JSON.stringify([scopeId, generation, providerIds]) : ''
  const [errorState, setErrorState] = useState<{ context: string; message: string }>(() => ({ context, message: '' }))
  const [successCount, setSuccessCount] = useState(0)
  const requestId = useRef(0)
  const clearError = useCallback((): void => {
    setErrorState((previous) => (previous.context === context && previous.message === '' ? previous : { context, message: '' }))
  }, [context])
  const refresh = useCallback(
    (options?: { reportSuccess?: boolean }): void => {
      if (!scopeId || generation === undefined || !providerIds) return
      const reportSuccess = options?.reportSuccess ?? true
      const requestContext = JSON.stringify([scopeId, generation, providerIds])
      const current = ++requestId.current
      refreshProviderCatalogs(
        scopeId,
        generation,
        providerIds,
        (): void => {
          if (requestId.current === current) setErrorState({ context: requestContext, message: '模型目录读取未完成，请重试刷新。' })
        },
        (): void => {
          if (requestId.current !== current) return
          setErrorState({ context: requestContext, message: '' })
          if (reportSuccess) setSuccessCount((count) => count + 1)
        },
      )
    },
    [generation, providerIds, scopeId],
  )
  const active = context !== ''
  useEffect((): void => {
    if (!active) {
      requestId.current += 1
      return
    }
    refresh()
  }, [active, refresh])
  if (errorState.context !== context) setErrorState({ context, message: '' })
  return { error: active && errorState.context === context ? errorState.message : '', clearError, refresh, successCount }
}

/** Apply task or default model selection changes and refresh the local and workbench views. */
export const useModelSelectionChooser = (task: { task_id: string; model?: ModelSelection } | undefined, scopeId: string | undefined, generation: string | undefined): ModelSelectionChooser => {
  const [error, setError] = useState('')
  const [normalizeError, setNormalizeError] = useState('')
  const [pending, setPending] = useState(false)
  const clearNormalizeError = useCallback((): void => {
    setNormalizeError((current) => (current ? '' : current))
  }, [])
  const choose = useCallback(
    async (selection: ModelSelection, preserveProfileDefault: boolean): Promise<boolean> => {
      if (!scopeId || generation === undefined) return false
      setPending(true)
      if (preserveProfileDefault) setNormalizeError('')
      else setError('')
      const scope = { scopeId, generation }
      const refresh = (): Promise<unknown> => Promise.all([refreshLocalView(), refreshWorkbench(scope)])
      const outcome = await settleAsync(async () => {
        if (task) {
          await desktopClient.selectTaskModel({
            ...scope,
            taskId: task.task_id,
            selection,
            ...(preserveProfileDefault ? { preserveProfileDefault: true } : {}),
            ...(task.model !== undefined ? { expectedModel: task.model } : {}),
          })
        } else {
          await desktopClient.setDefaultModel({ ...scope, selection })
        }
        await refresh()
      })
      if (!outcome.ok) {
        await settleAsync(refresh)
        const message = ipcErrorMessage(outcome.error, preserveProfileDefault ? '模型推理档位未自动调整，请刷新后重试。' : '模型选择未确认，请刷新后重试。')
        if (preserveProfileDefault) setNormalizeError(message)
        else setError(message)
      }
      setPending(false)
      return outcome.ok
    },
    [generation, scopeId, task],
  )
  const select = useCallback(
    (selection: ModelSelection): void => {
      void choose(selection, false)
    },
    [choose],
  )
  const normalize = useCallback((selection: ModelSelection): Promise<boolean> => choose(selection, true), [choose])
  return { error, normalizeError, pending, clearNormalizeError, select, normalize }
}
