/**
 * Module: renderer/settings/model-discovery
 * Responsibility: debounced automatic and explicit model listing preview for unsaved or edited custom compatible providers.
 * Boundary: previews /models through the discovery IPC; saving and catalog persistence stay in main process.
 */
import { useEffect, useRef, useState } from 'react'
import type { ModelProvider } from '@workspace/shared/capabilities'
import { desktopClient } from '../app/clients/settings.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'

type ModelDiscoveryStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface ModelDiscoveryState {
  status: ModelDiscoveryStatus
  models: string[]
  error: string
  canFetch: boolean
  needsKey: boolean
  refresh: () => void
}

type DiscoveryState = Pick<ModelDiscoveryState, 'status' | 'models' | 'error'>

const validEndpoint = (value: string): boolean => {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password && !url.search && !url.hash
  } catch {
    return false
  }
}

/** Auto-probe a custom endpoint's model listing as soon as endpoint and credentials are ready. */
export const useModelDiscovery = ({
  scopeId,
  generation,
  provider,
  apiKey,
  editing,
  savedProvider,
  enabled,
}: {
  scopeId: string
  generation: string
  provider: ModelProvider
  apiKey: string
  editing: boolean
  savedProvider?: (Pick<ModelProvider, 'id' | 'api' | 'baseURL'> & { hasKey: boolean }) | null | undefined
  enabled: boolean
}): ModelDiscoveryState => {
  const [state, setState] = useState<DiscoveryState>({ status: 'idle', models: [], error: '' })
  const requestId = useRef(0)
  const providerName = useRef(provider.name)
  useEffect((): void => {
    providerName.current = provider.name
  }, [provider.name])
  const { id: providerId, api: providerApi, baseURL: providerBaseURL } = provider
  const trimmedKey = apiKey.trim()
  const canFetch = enabled && validEndpoint(providerBaseURL) && !!providerId.trim()
  const endpointChanged = editing && !!savedProvider && (savedProvider.id !== providerId || savedProvider.api !== providerApi || savedProvider.baseURL !== providerBaseURL)
  const canReuseSavedKey = editing && !!savedProvider?.hasKey && !endpointChanged
  const hasCredential = trimmedKey !== '' || canReuseSavedKey
  const canAutoFetch = canFetch && hasCredential
  const needsKey = enabled && canFetch && editing && !canReuseSavedKey && trimmedKey === ''

  useEffect((): (() => void) | undefined => {
    const request = ++requestId.current
    const idleTimer = setTimeout((): void => {
      setState((current) => (current.status === 'idle' && !current.error && current.models.length === 0 ? current : { status: 'idle', models: [], error: '' }))
    }, 0)
    if (!enabled || !canAutoFetch) {
      return (): void => {
        clearTimeout(idleTimer)
      }
    }
    const timer = setTimeout((): void => {
      clearTimeout(idleTimer)
      setState({ status: 'loading', models: [], error: '' })
      void Promise.resolve()
        .then(() =>
          desktopClient.discoverModels({
            scopeId,
            generation,
            provider: { id: providerId, name: providerName.current, api: providerApi, baseURL: providerBaseURL },
            ...(trimmedKey ? { key: trimmedKey } : {}),
          }),
        )
        .then((models): void => {
          if (requestId.current === request) setState({ status: 'ready', models, error: '' })
        })
        .catch((error: unknown): void => {
          if (requestId.current === request) setState({ status: 'error', models: [], error: ipcErrorMessage(error, '获取模型列表失败，请检查接口地址或 API Key。') })
        })
    }, 450)
    return (): void => {
      clearTimeout(idleTimer)
      clearTimeout(timer)
    }
  }, [canAutoFetch, enabled, generation, providerApi, providerBaseURL, providerId, scopeId, trimmedKey])

  const refresh = (): void => {
    if (!canFetch) return
    const request = ++requestId.current
    setState({ status: 'loading', models: [], error: '' })
    void Promise.resolve()
      .then(() =>
        desktopClient.discoverModels({
          scopeId,
          generation,
          provider: { id: providerId, name: provider.name, api: providerApi, baseURL: providerBaseURL },
          ...(trimmedKey ? { key: trimmedKey } : {}),
        }),
      )
      .then((models): void => {
        if (requestId.current === request) setState({ status: 'ready', models, error: '' })
      })
      .catch((error: unknown): void => {
        if (requestId.current === request) setState({ status: 'error', models: [], error: ipcErrorMessage(error, '获取模型列表失败，请检查接口地址或 API Key。') })
      })
  }

  return { ...state, canFetch, needsKey, refresh }
}
