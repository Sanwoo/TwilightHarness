/**
 * Module: renderer/plugins/plugin-runtime-store
 * Responsibility: client plugin slot registry, activation context and lifecycle release.
 * Boundary: registry state only; filesystem/process execution stays in main.
 */
import type { ClientModule } from './plugin-client-module'
import type { BuiltinCatalog } from '@workspace/shared/capabilities'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { JsonValue } from '@workspace/shared/common'
import { createChangeNotifier } from '@workspace/shared/common'
import { createElement, useEffect, useState, type ReactElement } from 'react'
import { desktopClient } from '../app/clients/plugins.ts'
import { refreshLocalView } from '../app/local-state.ts'

/** Client plugin slot registry: owned by the current profile and disposed when catalog entries change. */
export type Renderer = (value: unknown) => ReactElement
export type SlotComponent = (props: { value: unknown }) => ReactElement
export interface ClientPluginContext {
  ui: { createElement: typeof createElement; useState: typeof useState; useEffect: typeof useEffect }
  registerSettings: (id: string, render: Renderer) => () => void
  registerResource: (id: string, render: Renderer) => () => void
  registerResult: (id: string, render: Renderer) => () => void
  bridge: {
    readSetting: (id: string) => Promise<unknown>
    writeSetting: (id: string, revision: number, value: JsonValue) => Promise<unknown>
    readResource: (id: string) => Promise<unknown>
  }
}
let entries = new Map<string, SlotComponent>()
const changeNotifier = createChangeNotifier()
const notify = changeNotifier.notify
export const subscribe = changeNotifier.subscribe
export const snapshot = (): ReadonlyMap<string, SlotComponent> => entries

const createSlotRegistrar = (module: BuiltinCatalog[number], isActive: () => boolean): { releases: (() => void)[]; register: (kind: string, id: string, render: Renderer) => () => void } => {
  const releases: (() => void)[] = []
  const register = (kind: string, id: string, render: Renderer): (() => void) => {
    const key = `${kind}:${module.id}:${id}`
    if (
      !isActive() ||
      !/^[a-z][a-z0-9_-]{0,63}$/.test(id) ||
      entries.has(key) ||
      releases.length >= 24 ||
      (kind === 'settings' && !module.settings.includes(id)) ||
      (kind === 'resources' && !module.resources.includes(id))
    )
      throw new Error('Invalid client registration')
    const Component: SlotComponent = ({ value }) => render(value)
    entries = new Map(entries).set(key, Component)
    notify()
    const dispose = (): void => {
      if (entries.get(key) !== Component) return
      entries = new Map(entries)
      entries.delete(key)
      notify()
    }
    releases.push(dispose)
    return dispose
  }
  return { releases, register }
}

const createPluginBridge = (
  module: BuiltinCatalog[number],
  scope: LocalScopeInput,
  isActive: () => boolean,
  check: (kind: 'settings' | 'resources', id: string) => void,
): ClientPluginContext['bridge'] => ({
  readSetting: (id) => {
    if (!isActive()) throw new Error('Client module disposed')
    check('settings', id)
    return desktopClient.readBuiltinSetting({ ...scope, id: id as 'browser' | 'skills' | 'ptc' })
  },
  writeSetting: (id, expectedRevision, value) => {
    if (!isActive()) throw new Error('Client module disposed')
    check('settings', id)
    return desktopClient.writeBuiltinSetting({ ...scope, id: id as 'browser' | 'skills' | 'ptc', expectedRevision, value }).then(async (saved) => {
      await refreshLocalView()
      return saved
    })
  },
  readResource: (id) => {
    if (!isActive()) throw new Error('Client module disposed')
    check('resources', id)
    return desktopClient.readBuiltinResource({ ...scope, id: id as 'skills' })
  },
})

/** Activate one loaded client plugin against its scoped bridge and return its disposal action. */
export const activateClient = (
  module: BuiltinCatalog[number],
  client: ClientModule,
  scope: LocalScopeInput,
  declarativeSetting: (pluginId: string, id: string, scope: LocalScopeInput, schema: JsonValue) => Renderer,
): (() => void) => {
  if (typeof client.activate !== 'function') throw new Error('Client plugin must export activate')
  let active = true
  const { releases, register } = createSlotRegistrar(module, () => active)
  const check = (kind: 'settings' | 'resources', id: string): void => {
    if (!module[kind].includes(id)) throw new Error('Bridge slot is outside the plugin namespace')
  }
  let instance: ReturnType<typeof client.activate>
  try {
    instance = client.activate({
      ui: { createElement, useState, useEffect },
      registerSettings: (id, render) => register('settings', id, render),
      registerResource: (id, render) => register('resources', id, render),
      registerResult: (id, render) => register('results', id, render),
      bridge: createPluginBridge(module, scope, () => active, check),
    })
    if (!instance || typeof instance.dispose !== 'function') throw new Error('Client activate must return dispose')
    module.settingSchemas?.forEach(({ id, schema }) => {
      if (!entries.has(`settings:${module.id}:${id}`)) register('settings', id, declarativeSetting(module.id, id, scope, schema))
    })
  } catch (error: unknown) {
    active = false
    releases.reverse().forEach((release) => release())
    throw error
  }
  return (): void => {
    if (!active) return
    active = false
    try {
      instance.dispose()
    } finally {
      releases.reverse().forEach((release) => release())
    }
  }
}
