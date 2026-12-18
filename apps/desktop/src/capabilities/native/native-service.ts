import type {
  ImageAttachmentRef,
  JsonValue,
  NativeApps,
  NativeIdentity,
  NativeObservation,
  NativePermissions,
  NativeResult,
  NativeSelection,
  NativeSessionView,
  NativeStatus,
  NativeToolInput,
  OperationApprovalScope,
} from '@workspace/shared'
import { createSerialQueue, JsonValueSchema, parseDto, snapshotJsonValue } from '@workspace/shared/common'
import {
  NativeAppsSchema,
  NativeIdentitySchema,
  NativeObservationSchema,
  NativePermissionsSchema,
  NativeToolInputSchema,
  NativeWindowSchema,
  normalizeNativeKeyChord,
} from '@workspace/shared/capabilities'
import { randomUUID } from 'node:crypto'
import { Type, type Static } from 'typebox'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import { openDurableStore } from '../../storage/durable-store.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { createNativeRuntime, nativeHelperDirectory, nativeHelperSupport, type NativeRuntime } from './native-runtime.ts'

const exact = { additionalProperties: false }
const selectedSchema = Type.Object(
  {
    appHandle: Type.String(),
    authorization: NativeIdentitySchema,
    pid: Type.Union([Type.Integer(), Type.Null()]),
    bundleId: Type.Optional(Type.String()),
    name: Type.Optional(Type.String()),
    applicationIcon: Type.Optional(Type.String()),
  },
  exact,
)
const runningSchema = Type.Array(Type.Object({ pid: Type.Integer({ minimum: 1 }), name: Type.String(), bundleId: Type.Optional(Type.String()) }, exact), { maxItems: 1000 })
const captureSchema = Type.Object(
  {
    mimeType: Type.Literal('image/png'),
    data: Type.String({ maxLength: 32000000 }),
    pixelWidth: Type.Integer({ minimum: 1 }),
    pixelHeight: Type.Integer({ minimum: 1 }),
    bounds: NativeWindowSchema.properties.bounds,
    coordinateSpace: Type.Literal('window-points'),
    windowId: NativeWindowSchema.properties.windowId,
  },
  exact,
)
const osSchema = Type.Object(
  { accessibility: Type.Boolean(), screenRecording: Type.Boolean(), helper: JsonValueSchema, parent: JsonValueSchema, launchApplication: Type.Optional(JsonValueSchema) },
  exact,
)

interface Selection {
  value: NativeSelection
  appHandle: string
  session: Session
  revoked: number
}
interface Observation {
  value: NativeObservation
  time: number
}
interface Screenshot {
  id: string
  snapshotId: string
  appHandle: string
  value: Omit<Static<typeof captureSchema>, 'data'>
  ref?: ImageAttachmentRef
}
interface Session {
  id: string
  runtime: NativeRuntime
  abort: AbortController
  selections: Map<string, Selection>
  observations: Map<string, Observation>
  screenshots: Map<string, Screenshot>
  view: NativeSessionView
}
export interface NativeBinding {
  prepare: (input: NativeToolInput) => Promise<void>
  approval: () => OperationApprovalScope | undefined
  denied: () => Promise<void>
  execute: (input: NativeToolInput) => Promise<NativeResult>
}
export interface NativeService {
  status: () => Promise<NativeStatus>
  discover: (query?: string) => Promise<NativeApps>
  inspect: (selector: string) => Promise<NativeSelection>
  describe: (selectionId: string) => NativeSelection | undefined
  consent: (selectionId: string, decision: 'always' | 'deny') => Promise<NativeStatus>
  revoke: (id: string) => Promise<NativeStatus>
  permission: (permission: 'accessibility' | 'screenRecording', action: 'request' | 'settings') => Promise<NativeStatus>
  bind: (options: {
    sessionId: string
    signal: AbortSignal
    guard: () => Promise<void>
    approvedSelection?: boolean
    saveImages?: (images: { data: Buffer; mediaType: 'image/png'; name: string }[]) => Promise<ImageAttachmentRef[]>
  }) => NativeBinding
  view: (sessionId: string) => NativeSessionView
  authorizeImage: (sessionId: string, ref: ImageAttachmentRef) => void
  cancel: (sessionId: string) => Promise<void>
  suspend: () => Promise<void>
  close: () => Promise<void>
}

/** Profile-local DSH identity decisions use the existing durable store; live handles never persist. */
export const openNativeService = async (options: { directory: string; processes: ProcessHost; changed: () => void }): Promise<NativeService> => {
  const store = await openDurableStore<NativePermissions>({
    directory: options.directory,
    name: 'native-permissions',
    limit: 4 * 1024 * 1024,
    initial: { revision: 0, applications: {} },
    validate: (raw) => {
      const state = parseDto(NativePermissionsSchema, raw)
      if (Object.entries(state.applications).some(([id, app]) => app.identity.id !== id)) throw new Error('Native permission identity mismatch')
      return state
    },
  })
  const queue = createSerialQueue()
  const sessions = new Map<string, Session>()
  const candidates = new Map<string, Selection>()
  const blocked = new Set<string>()
  let closed = false
  let permissionFailure = false
  const emptyView = (): NativeSessionView => ({ selection: null, appHandle: null, observation: null, lastResult: null, error: null })
  const session = async (id: string): Promise<Session> => {
    if (closed) throw new Error('原生 CUA 已关闭。')
    if (permissionFailure) throw new ToolExecutionError('NATIVE_PERMISSION_STORAGE_FAILED', '应用许可保存失败，原生访问已冻结。请修复本机存储，重启应用后核对已保存许可。')
    const old = sessions.get(id)
    if (old && !old.abort.signal.aborted && !old.runtime.unavailable()) return old
    if (old) await invalidate(old)
    if (sessions.size >= 32) throw new Error('原生 Session 数量已达上限，请关闭闲置 Session。')
    const value: Session = {
      id,
      runtime: createNativeRuntime(options.processes, options.directory),
      abort: new AbortController(),
      selections: new Map(),
      observations: new Map(),
      screenshots: new Map(),
      view: emptyView(),
    }
    sessions.set(id, value)
    return value
  }
  const allowed = (selection: Selection): boolean => {
    const saved = store.select((state) => state.applications[selection.value.identity.id])
    return (
      !blocked.has(selection.value.identity.id) &&
      !permissionFailure &&
      !selection.session.abort.signal.aborted &&
      !!saved &&
      saved.revoked === selection.revoked &&
      (saved.always || saved.sessions[selection.session.id] === 'allow')
    )
  }
  const save = (identity: NativeIdentity, update: (previous: NativePermissions['applications'][string]) => NativePermissions['applications'][string]): Promise<NativePermissions> =>
    store
      .commit(
        store.revision(),
        (): void => {
          if (closed) throw new Error('原生许可已关闭。')
        },
        (state) => ({
          revision: state.revision + 1,
          applications: { ...state.applications, [identity.id]: update(state.applications[identity.id] ?? { identity, revoked: 0, always: false, sessions: {} }) },
        }),
      )
      .catch(async (error: unknown): Promise<never> => {
        permissionFailure = true
        await Promise.all([...sessions.values()].map(invalidate))
        throw new ToolExecutionError(
          'NATIVE_PERMISSION_STORAGE_FAILED',
          `应用许可保存失败，已停止原生访问。请修复本机存储，重启应用后核对许可。${error instanceof Error ? error.message : ''}`.slice(0, 2000),
        )
      })
  const select = async (owner: Session, selector: string, signal: AbortSignal): Promise<Selection> => {
    const raw = parseDto(selectedSchema, await owner.runtime.request('getApp', { selector }, signal))
    const selected: Selection = {
      value: { selectionId: randomUUID(), identity: raw.authorization, pid: raw.pid, ...(raw.bundleId ? { bundleId: raw.bundleId } : {}) },
      appHandle: raw.appHandle,
      session: owner,
      revoked: store.select((state) => state.applications[raw.authorization.id])?.revoked ?? 0,
    }
    if (candidates.size >= 100) candidates.delete(candidates.keys().next().value!)
    candidates.set(selected.value.selectionId, selected)
    return selected
  }
  const invalidate = (owner: Session): Promise<void> => {
    owner.abort.abort(new Error('原生操作已取消；请重新选择并观察。'))
    owner.selections.clear()
    owner.observations.clear()
    owner.screenshots.clear()
    owner.view = emptyView()
    candidates.forEach((selection, key): void => {
      if (selection.session === owner) candidates.delete(key)
    })
    sessions.delete(owner.id)
    options.changed()
    return owner.runtime.close()
  }
  const status = async (): Promise<NativeStatus> => {
    const support = await nativeHelperSupport()
    const base: NativeStatus = {
      ...support,
      platform: `${process.platform}-${process.arch}`,
      helper: nativeHelperDirectory,
      signing: 'development-adhoc',
      os: { accessibility: false, screenRecording: false, details: {} },
      applications: store.select((state) => Object.values(state.applications)),
    }
    if (permissionFailure) return { ...base, phase: 'failed', message: '应用许可保存失败，原生访问已冻结。请修复本机存储，重启应用后核对已保存许可。' }
    if (support.phase !== 'ready' || closed) return base
    try {
      const owner = await session('catalog')
      const value = parseDto(osSchema, await owner.runtime.request('permissionStatus', {}, owner.abort.signal))
      return { ...base, os: { accessibility: value.accessibility, screenRecording: value.screenRecording, details: snapshotJsonValue(value) } }
    } catch (error: unknown) {
      return { ...base, phase: 'failed', message: error instanceof Error ? error.message.slice(0, 2000) : '原生权限检查失败。' }
    }
  }
  const discover = async (query?: string): Promise<NativeApps> => {
    const owner = await session('catalog')
    if (query) return parseDto(NativeAppsSchema, await owner.runtime.request('findApps', { query, maxAppMatches: 20 }, owner.abort.signal))
    return parseDto(runningSchema, await owner.runtime.request('listApps', {}, owner.abort.signal)).map((app) => ({
      id: app.bundleId ?? String(app.pid),
      displayName: app.name,
      pid: app.pid,
      isRunning: true,
    }))
  }
  const bind: NativeService['bind'] = (binding) => {
    let prepared: Selection | undefined
    const approve = (): OperationApprovalScope | undefined => {
      if (!prepared || allowed(prepared)) return undefined
      return {
        operation: '原生应用访问',
        target: `${prepared.value.identity.name} · ${prepared.value.bundleId ?? prepared.value.identity.executablePath ?? prepared.value.identity.id}`,
        scope: '允许此 Session 启动、观察、截图及控制此应用身份；同身份副本共享许可。持久许可请在本机权限页设置。',
        permissions: ['native:application'],
        reason: '许可按 Bundle ID（无 Bundle ID 时才按可执行路径），不认证发布者。系统辅助功能与屏幕录制权限需另行授予。',
      }
    }
    return {
      prepare: async (input): Promise<void> => {
        if (input.method !== 'getApp') return
        await queue.run(async (): Promise<void> => {
          await binding.guard()
          const owner = await session(binding.sessionId)
          const selected = await select(owner, input.params.selector, AbortSignal.any([binding.signal, owner.abort.signal]))
          prepared = selected
          const grant = store.select((state) => state.applications[selected.value.identity.id])
          if (blocked.has(prepared.value.identity.id) || (!grant?.always && grant?.sessions[binding.sessionId] === 'deny'))
            throw new ToolExecutionError('APP_ACCESS_DENIED', '用户已拒绝此应用；请勿重试或使用其他工具绕过。用户可在权限页重新授权。')
        })
      },
      approval: approve,
      denied: async (): Promise<void> => {
        const selected = prepared
        if (!selected) return
        await queue.run(async (): Promise<void> => {
          await save(selected.value.identity, (previous) => ({ ...previous, sessions: { ...previous.sessions, [binding.sessionId]: 'deny' } }))
          await invalidate(selected.session)
        })
      },
      execute: (input) =>
        queue.run(async (): Promise<NativeResult> => {
          const owner = await session(binding.sessionId)
          const signal = AbortSignal.any([binding.signal, owner.abort.signal])
          let inputDispatched = false
          let launchDispatched = false
          try {
            signal.throwIfAborted()
            await binding.guard()
            let result: NativeResult
            if (input.method === 'getCapabilities') {
              const capabilities = parseDto(Type.Record(Type.String(), JsonValueSchema), await owner.runtime.request(input.method, {}, signal))
              result = {
                method: input.method,
                value: { ...capabilities, coordinateSpace: 'screenshot-pixels', methods: [...new Set(NativeToolInputSchema.anyOf.map((variant) => variant.properties.method.const))] },
              }
            } else if (input.method === 'listApps' || input.method === 'findApps') {
              result = { method: input.method, value: await discover(input.method === 'findApps' ? input.params.query : undefined) }
            } else if (input.method === 'getApp') {
              const selected = prepared ?? (await select(owner, input.params.selector, signal))
              const saved = store.select((state) => state.applications[selected.value.identity.id])
              if (selected.session !== owner || selected.revoked !== (saved?.revoked ?? 0) || blocked.has(selected.value.identity.id))
                throw new ToolExecutionError('APP_ACCESS_REVOKED', '应用许可已改变，请重新选择。')
              // Only operation approval-approved model execution reaches this branch without a saved grant.
              if (!allowed(selected)) {
                if (!binding.approvedSelection || !prepared) throw new ToolExecutionError('APP_ACCESS_REQUIRED', '请先在本机权限页明确授予此应用访问许可。')
              }
              // Persistent consent also records its Session use so revocation retains the refusal.
              if (saved?.sessions[binding.sessionId] !== 'allow') {
                await save(selected.value.identity, (previous) => ({ ...previous, identity: selected.value.identity, sessions: { ...previous.sessions, [binding.sessionId]: 'allow' } }))
              }
              signal.throwIfAborted()
              owner.selections.set(selected.appHandle, selected)
              if (selected.value.pid === null) {
                launchDispatched = true
                const launched = parseDto(
                  Type.Object({ appHandle: Type.String(), pid: Type.Integer({ minimum: 1 }), name: Type.String(), bundleId: Type.Optional(Type.String()) }, exact),
                  await owner.runtime.request('launchApp', { appHandle: selected.appHandle }, signal),
                )
                selected.value.pid = launched.pid
              }
              owner.view = { ...emptyView(), selection: selected.value, appHandle: selected.appHandle }
              result = { method: input.method, value: snapshotJsonValue({ ...selected.value, appHandle: selected.appHandle }) }
            } else {
              const selected = owner.selections.get(input.params.appHandle)
              if (!selected || !allowed(selected)) throw new ToolExecutionError('APP_ACCESS_REQUIRED', '应用未授权、句柄已失效或许可已撤销，请重新选择。')
              owner.view.selection = selected.value
              owner.view.appHandle = selected.appHandle
              const permissions = parseDto(osSchema, await owner.runtime.request('permissionStatus', {}, signal))
              if (!permissions.accessibility || (input.method === 'screenshot' && !permissions.screenRecording))
                throw new ToolExecutionError('PERMISSION_DENIED', '请在 macOS 隐私与安全性中授予辅助功能权限；截图还需要屏幕录制权限。授权后请重新观察，不会重放输入。')
              const params: Record<string, JsonValue> = { ...input.params }
              const observation = 'snapshotId' in input.params ? owner.observations.get(input.params.snapshotId) : undefined
              if ('snapshotId' in input.params && (!observation || observation.value.appHandle !== selected.appHandle || Date.now() - observation.time > 60000))
                throw new ToolExecutionError('STALE_SNAPSHOT', '观察已过期，请重新读取 AX 状态。')
              const requestedWindow = 'windowId' in input.params ? input.params.windowId : undefined
              if (
                requestedWindow !== undefined &&
                input.method !== 'getState' &&
                (!observation?.value.windows.some((window) => window.windowId === requestedWindow) || (observation.value.windowId !== null && observation.value.windowId !== requestedWindow))
              )
                throw new ToolExecutionError('WINDOW_CHANGED', '窗口不属于最近观察，请重新读取。')
              if (input.method === 'typeText' || input.method === 'pressKey') {
                if (observation!.value.focusedWindowId !== input.params.windowId) throw new ToolExecutionError('WINDOW_CHANGED', '按键目标不是观察到的焦点窗口，请重新观察或明确选择前台操作。')
              }
              if ('screenshotId' in input.params) {
                const screenshot = owner.screenshots.get(input.params.screenshotId)
                if (!screenshot || screenshot.appHandle !== selected.appHandle || screenshot.snapshotId !== input.params.snapshotId || screenshot.value.windowId !== input.params.windowId)
                  throw new ToolExecutionError('SCREENSHOT_REQUIRED', '坐标输入必须对应最近 AX 观察及该窗口的截图。')
                for (const [x, y] of input.method === 'drag'
                  ? [
                      ['fromX', 'fromY'],
                      ['toX', 'toY'],
                    ]
                  : [['x', 'y']]) {
                  const px = Number(params[x!]),
                    py = Number(params[y!])
                  if (px >= screenshot.value.pixelWidth || py >= screenshot.value.pixelHeight) throw new ToolExecutionError('INVALID_COORDINATE', '坐标超出截图像素范围。')
                  params[x!] = (px * screenshot.value.bounds.width) / screenshot.value.pixelWidth
                  params[y!] = (py * screenshot.value.bounds.height) / screenshot.value.pixelHeight
                }
                delete params.screenshotId
              }
              delete params.reason
              if (input.method === 'getState') Object.assign(params, { maxElements: 2000, maxDepth: 25 })
              if (input.method === 'drag') Object.assign(params, { durationMs: 400, steps: 20 })
              if (input.method === 'pressKey') {
                try {
                  Object.assign(params, normalizeNativeKeyChord(input.params.key, input.params.modifiers))
                } catch (error: unknown) {
                  throw new ToolExecutionError('INVALID_ARGUMENT', error instanceof Error ? error.message : '组合键无效。')
                }
              }
              if (input.method === 'typeText' || input.method === 'pressKey') delete params.snapshotId
              inputDispatched = !['getState', 'listWindows', 'screenshot'].includes(input.method)
              const raw = await owner.runtime.request(input.method, params, signal)
              if (input.method === 'getState') {
                const state = parseDto(NativeObservationSchema, raw)
                if (state.appHandle !== selected.appHandle || state.pid !== selected.value.pid) throw new Error('原生观察身份不符。')
                owner.observations.forEach((old, key): void => {
                  if (old.value.appHandle === state.appHandle && old.value.windowId === state.windowId) owner.observations.delete(key)
                })
                owner.screenshots.clear()
                owner.observations.set(state.snapshotId, { value: state, time: Date.now() })
                owner.view.observation = state
                result = { method: input.method, value: snapshotJsonValue({ ...state, elements: [] }) }
              } else if (input.method === 'screenshot') {
                const image = parseDto(captureSchema, raw)
                if (image.windowId !== input.params.windowId) throw new Error('原生截图窗口身份不符。')
                if (!binding.saveImages) throw new Error('B07 图片存储不可用，请授予项目文件许可并使用支持图片的模型。')
                const { data: encoded, ...value } = image
                const data = Buffer.from(encoded, 'base64')
                if (data.toString('base64') !== encoded) throw new Error('原生截图编码无效。')
                const [ref] = await binding.saveImages([{ data, mediaType: 'image/png', name: 'native-window.png' }])
                signal.throwIfAborted()
                if (!ref || !allowed(selected)) throw new Error('截图保存后应用许可已失效。')
                const screenshot: Screenshot = {
                  id: randomUUID(),
                  appHandle: selected.appHandle,
                  snapshotId: input.params.snapshotId,
                  value: { ...value, pixelWidth: ref.width, pixelHeight: ref.height },
                  ref,
                }
                owner.screenshots.set(screenshot.id, screenshot)
                result = {
                  method: input.method,
                  value: snapshotJsonValue({
                    mimeType: value.mimeType,
                    pixelWidth: ref.width,
                    pixelHeight: ref.height,
                    windowId: value.windowId,
                    coordinateSpace: 'screenshot-pixels',
                    windowBoundsPoints: value.bounds,
                    screenshotId: screenshot.id,
                    snapshotId: screenshot.snapshotId,
                  }),
                  screenshot: ref,
                }
              } else {
                if (input.method === 'listWindows') parseDto(Type.Array(NativeWindowSchema, { maxItems: 1000 }), raw)
                else {
                  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.dispatched !== true || raw.verified !== false) throw new Error('原生动作未返回派发回执。')
                  owner.observations.clear()
                  owner.screenshots.clear()
                  owner.view.observation = null
                }
                result = { method: input.method, value: raw }
              }
            }
            await binding.guard()
            signal.throwIfAborted()
            owner.view.lastResult = result
            owner.view.error = null
            options.changed()
            return result
          } catch (error: unknown) {
            owner.view.error = (error instanceof Error ? error.message : '原生操作失败。').slice(0, 2000)
            if (inputDispatched || signal.aborted || input.method === 'getState' || input.method === 'screenshot') {
              owner.observations.clear()
              owner.screenshots.clear()
              owner.view.observation = null
            }
            options.changed()
            if (launchDispatched || (inputDispatched && (signal.aborted || (error instanceof ToolExecutionError && /CANCEL|TIMEOUT|CLOSED|PROTOCOL|CLEANUP/.test(error.code)))))
              throw new ToolExecutionError('NATIVE_EFFECT_UNKNOWN', '原生操作可能已产生部分效果，已停止且不会自动重试。请先核对运行中的应用并重新观察。')
            throw error
          }
        }),
    }
  }
  return {
    status: () => queue.run(status),
    discover: (query) => queue.run(() => discover(query)),
    inspect: (selector) =>
      queue.run(async () => {
        const owner = await session('catalog')
        return (await select(owner, selector, owner.abort.signal)).value
      }),
    describe: (selectionId) => {
      const selected = candidates.get(selectionId)
      return selected ? structuredClone(selected.value) : undefined
    },
    consent: (selectionId, decision) =>
      queue.run(async () => {
        const selected = candidates.get(selectionId)
        if (!selected) throw new Error('应用选择已过期，请重新选择。')
        await save(selected.value.identity, (previous) => ({
          identity: selected.value.identity,
          revoked: previous.revoked + 1,
          always: decision === 'always',
          sessions: decision === 'always' ? {} : Object.fromEntries(Object.keys(previous.sessions).map((id) => [id, 'deny' as const])),
        }))
        await Promise.all([...sessions.values()].filter((owner) => [...owner.selections.values()].some((row) => row.value.identity.id === selected.value.identity.id)).map(invalidate))
        options.changed()
        return status()
      }),
    revoke: (id) => {
      blocked.add(id)
      const affected = [...sessions.values()].filter((owner) => [...owner.selections.values(), ...candidates.values()].some((row) => row.session === owner && row.value.identity.id === id))
      const cleanup = Promise.all(affected.map(invalidate))
      return queue
        .run(async () => {
          try {
            const previous = store.select((state) => state.applications[id])
            if (previous)
              await save(previous.identity, (app) => ({ ...app, revoked: app.revoked + 1, always: false, sessions: Object.fromEntries(Object.keys(app.sessions).map((id) => [id, 'deny' as const])) }))
          } finally {
            await cleanup
          }
          options.changed()
          return status()
        })
        .finally((): void => {
          blocked.delete(id)
        })
    },
    permission: (permission, action) =>
      queue.run(async () => {
        const owner = await session('catalog')
        await owner.runtime.request(action === 'request' ? 'requestPermission' : 'openPermissionSettings', { permission }, owner.abort.signal)
        return status()
      }),
    bind,
    view: (id) => structuredClone(sessions.get(id)?.view ?? emptyView()),
    authorizeImage: (id, ref): void => {
      const owner = sessions.get(id)
      const screenshot = owner && [...owner.screenshots.values()].find((row) => row.ref?.fileId === ref.fileId && row.ref.hash === ref.hash && row.ref.version === ref.version)
      if (!owner || !screenshot || !allowed(owner.selections.get(screenshot.appHandle)!)) throw new Error('截图访问许可已失效。')
    },
    cancel: async (id): Promise<void> => {
      const owner = sessions.get(id)
      if (owner) await invalidate(owner)
    },
    suspend: async (): Promise<void> => {
      await Promise.all([...sessions.values()].map(invalidate))
      await queue.run(async (): Promise<void> => {})
    },
    close: async (): Promise<void> => {
      closed = true
      await Promise.all([...sessions.values()].map(invalidate))
      await queue.run(() => store.close())
    },
  }
}
