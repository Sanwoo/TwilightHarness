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

export const validEndpoint = (value: string): boolean => {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password && !url.search && !url.hash
  } catch {
    return false
  }
}

/** Auto-probe a custom endpoint's model listing only once both endpoint and credentials are ready. */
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
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const providerName = useRef(provider.name)
  useEffect((): void => {
    providerName.current = provider.name
  }, [provider.name])
  const { id: providerId, api: providerApi, baseURL: providerBaseURL } = provider
  const trimmedKey = apiKey.trim()
  const endpointReady = enabled && validEndpoint(providerBaseURL) && !!providerId.trim()
  const endpointChanged = editing && !!savedProvider && (savedProvider.id !== providerId || savedProvider.api !== providerApi || savedProvider.baseURL !== providerBaseURL)
  const canReuseSavedKey = editing && !!savedProvider?.hasKey && !endpointChanged
  const hasCredential = trimmedKey !== '' || canReuseSavedKey
  const canFetch = endpointReady && hasCredential
  const needsKey = endpointReady && !hasCredential

  useEffect((): (() => void) | undefined => {
    const request = ++requestId.current
    const idleTimer = setTimeout((): void => {
      if (requestId.current !== request) return
      setState((current) => (current.status === 'idle' && !current.error && current.models.length === 0 ? current : { status: 'idle', models: [], error: '' }))
    }, 0)
    if (!canFetch) {
      return (): void => {
        clearTimeout(idleTimer)
      }
    }
    const timer = setTimeout((): void => {
      clearTimeout(idleTimer)
      if (requestId.current !== request) return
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
          if (requestId.current === request) setState({ status: 'error', models: [], error: ipcErrorMessage(error, '获取模型列表失败，请检查接口或 API Key。') })
        })
    }, 450)
    debounceTimer.current = timer
    return (): void => {
      clearTimeout(idleTimer)
      clearTimeout(timer)
      if (debounceTimer.current === timer) debounceTimer.current = undefined
    }
  }, [canFetch, generation, providerApi, providerBaseURL, providerId, scopeId, trimmedKey])

  const refresh = (): void => {
    if (!canFetch) return
    if (debounceTimer.current !== undefined) {
      clearTimeout(debounceTimer.current)
      debounceTimer.current = undefined
    }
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
        if (requestId.current === request) setState({ status: 'error', models: [], error: ipcErrorMessage(error, '获取模型列表失败，请检查接口或 API Key。') })
      })
  }

  return { ...state, canFetch, needsKey, refresh }
}
