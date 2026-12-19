import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Type } from 'typebox'
import type { IpcMainInvokeEvent } from 'electron'
import { createIpcRegistration } from '../src/platform/ipc/ipc-registration.ts'
import { guardedProfileOperation } from '../src/app/guarded-operation.ts'
import type { TrustedConfirmation, TrustedConfirmationRequest } from '../src/kernel/policy/index.ts'
import type { ProfileScopePort } from '../src/kernel/contracts/profile.ts'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { domainErrorCode, LocalOperationError, OperationCancelledError, StorageRecoveryError } from '../src/kernel/errors/domain-error.ts'

/** Deliberately narrow consumer-defined resource: guarded operation must not require the full composition type. */
interface TestResources extends ProfileScopePort {
  label: string
}

const request: TrustedConfirmationRequest = { kind: 'execution-settings', title: '确认', message: '确认', detail: '确认', confirmLabel: '确认' }
const scope = { scopeId: 'scope', generation: 'generation', projectId: 'project' } as unknown as LocalScopeInput
const resources = (label = 'narrow'): TestResources => ({ scope, assertScope: () => {}, revision: () => 1, label })
const controllerFor = (value: TestResources) => ({ use: async <T>(operation: (resources: TestResources) => T | Promise<T>): Promise<T> => operation(value) })

test('guardedProfileOperation rejects a transition that appears after planning even without a prompt', async (): Promise<void> => {
  const state = { value: 1 }
  let prompts = 0
  const trusted: TrustedConfirmation = {
    confirm: async () => {
      prompts++
      return true
    },
  }
  await assert.rejects(
    guardedProfileOperation({
      controller: controllerFor(resources()),
      trusted,
      inspect: (): { binding: string; request?: TrustedConfirmationRequest } => {
        if (state.value === 1) {
          state.value = 2
          return { binding: 'stable' }
        }
        return { binding: 'stable', request }
      },
      commit: () => {
        throw new Error('must not commit')
      },
    }),
    /状态已变化/,
  )
  assert.equal(prompts, 0)
})

test('guardedProfileOperation confirms once then rechecks and commits the current binding using the narrow resource', async (): Promise<void> => {
  const seen: TrustedConfirmationRequest[] = []
  const trusted: TrustedConfirmation = {
    confirm: async (value) => {
      seen.push(value)
      return true
    },
  }
  const committed = await guardedProfileOperation({
    controller: controllerFor(resources()),
    trusted,
    inspect: (value) => ({ request, binding: value.label }),
    commit: (value) => `committed:${value.label}`,
  })
  assert.equal(committed, 'committed:narrow')
  assert.equal(seen.length, 1)
})

test('guardedProfileOperation rejects cancellation and binding drift', async (): Promise<void> => {
  await assert.rejects(
    guardedProfileOperation({
      controller: controllerFor(resources()),
      trusted: { confirm: async () => false },
      inspect: () => ({ request, binding: 'planned' }),
      commit: () => 'never',
    }),
    /操作已取消/,
  )
  let inspections = 0
  await assert.rejects(
    guardedProfileOperation({
      controller: controllerFor(resources()),
      trusted: { confirm: async () => true },
      inspect: () => ({ request, binding: inspections++ === 0 ? 'planned' : 'changed' }),
      commit: () => 'never',
    }),
    /状态已变化/,
  )
})

test('IPC registration sanitizes action errors and preserves explicit domain errors', async (): Promise<void> => {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>()
  const ipc = {
    handle: (channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>): void => {
      handlers.set(channel, listener)
    },
    removeHandler: (channel: string): void => {
      handlers.delete(channel)
    },
  }
  const frame = { url: 'file:///app/index.html' }
  const sender = { mainFrame: frame }
  const window = { isDestroyed: (): boolean => false, webContents: sender } as never
  const registration = createIpcRegistration(ipc, window, frame.url)
  registration.input('test:domain', Type.Object({ ok: Type.Boolean() }), (input) => {
    if (!input.ok) throw new LocalOperationError('domain message')
    throw new Error('private /secret/path')
  })
  const event = { sender, senderFrame: frame } as unknown as IpcMainInvokeEvent
  const handler = handlers.get('test:domain')!
  await assert.rejects(handler(event, { ok: false }), (error: unknown) => error instanceof Error && error.message === 'domain message')
  await assert.rejects(handler(event, { ok: true }), (error: unknown) => error instanceof Error && error.message.includes('本地操作未完成'))
  registration.dispose()
  assert.equal(handlers.size, 0)
})

test('domain errors expose stable categories without colliding with domain code fields', () => {
  assert.equal(domainErrorCode(new LocalOperationError('x')), 'local-operation')
  assert.equal(domainErrorCode(new OperationCancelledError()), 'operation-cancelled')
  assert.equal(domainErrorCode(new StorageRecoveryError('x')), 'storage-recovery')
  assert.equal(domainErrorCode(new Error('x')), 'internal')
})
