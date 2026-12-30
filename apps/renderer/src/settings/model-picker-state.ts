/**
 * Module: renderer/settings/model-picker-state
 * Responsibility: model catalog refresh effects and model selection mutation state for the picker.
 * Boundary: owns picker IPC side effects; option rendering lives in model-picker-parts.
 */
import { useEffect, useState } from 'react'
import type { ModelSelection } from '@workspace/shared/capabilities'
import { acceptModelCatalogChange, refreshLocalView } from '../app/local-state.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { refreshWorkbench } from '../workbench/workbench-state.ts'
import { desktopClient } from '../app/clients/settings.ts'
import { settleAsync } from '../app/async-result.ts'

/** Pending state, error text and selection action returned by the model picker controller. */
export interface ModelSelectionChooser {
  error: string
  pending: boolean
  setError: (error: string) => void
  select: (selection: ModelSelection) => void
}

/** Request the latest remote catalog for each visible provider, reporting failures only when requested. */
export const refreshProviderCatalogs = (scopeId: string, generation: string, providerIds: string, onError?: () => void): void => {
  providerIds.split('\n').forEach((providerId): void => {
    void desktopClient
      .getModelCatalog({ scopeId, generation, providerId })
      .then(acceptModelCatalogChange)
      .catch((): void => {
        onError?.()
      })
  })
}

/** Load provider catalogs whenever the visible provider set or profile scope changes. */
export const useModelCatalogRefresh = (scopeId: string | undefined, generation: string | undefined, providerIds: string): void => {
  useEffect((): void => {
    if (!scopeId || !generation || !providerIds) return
    refreshProviderCatalogs(scopeId, generation, providerIds)
  }, [providerIds, scopeId, generation])
}

/** Apply task or default model selection changes and refresh the local and workbench views. */
export const useModelSelectionChooser = (task: { task_id: string; model?: ModelSelection } | undefined, scopeId: string | undefined, generation: string | undefined): ModelSelectionChooser => {
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const choose = async (selection: ModelSelection): Promise<void> => {
    if (!scopeId || generation === undefined) return
    setPending(true)
    setError('')
    const scope = { scopeId, generation }
    const outcome = await settleAsync(async () => {
      if (task) await desktopClient.selectTaskModel({ ...scope, taskId: task.task_id, selection, ...(task.model !== undefined ? { expectedModel: task.model } : {}) })
      else await desktopClient.setDefaultModel({ ...scope, selection })
      await Promise.all([refreshLocalView(), refreshWorkbench(scope)])
    })
    if (!outcome.ok) setError(ipcErrorMessage(outcome.error, '模型选择未确认，请刷新后重试。'))
    setPending(false)
  }
  const select = (selection: ModelSelection): void => {
    void choose(selection)
  }
  return { error, pending, setError, select }
}
