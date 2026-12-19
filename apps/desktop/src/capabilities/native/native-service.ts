import { type NativePermissions, NativePermissionsSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import type { DurableStore } from '../../storage/durable-store.ts'
import { openDurableStore } from '../../storage/durable-store.ts'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import type { NativeService } from './native-contracts.ts'
import { createNativeBinding } from './native-binding.ts'
import { createNativeServiceState } from './native-service-state.ts'
import { createNativeServiceApi } from './native-service-api.ts'

export type { NativeBinding, NativeService } from './native-contracts.ts'

const openNativePermissionsStore = (directory: string): Promise<DurableStore<NativePermissions>> =>
  openDurableStore<NativePermissions>({
    directory,
    name: 'native-permissions',
    limit: 4 * 1024 * 1024,
    initial: { revision: 0, applications: {} },
    validate: (raw) => {
      const state = parseDto(NativePermissionsSchema, raw)
      if (Object.entries(state.applications).some(([id, app]) => app.identity.id !== id)) throw new Error('Native permission identity mismatch')
      return state
    },
  })

/**
 * Module: capabilities/native/native-service
 * Responsibility: profile-local native permissions store, service lifecycle, catalog and session admission.
 * Boundary: Electron/auth policy stays in app; binding implementation lives in native-binding.
 */
/** Profile-local DSH identity decisions use the existing durable store; live handles never persist. */
export const openNativeService = async (options: { directory: string; processes: ProcessHost; changed: () => void }): Promise<NativeService> => {
  const store = await openNativePermissionsStore(options.directory)
  const state = createNativeServiceState(options, store)
  const bind: NativeService['bind'] = createNativeBinding({
    options,
    queue: state.queue,
    store,
    blocked: state.blocked,
    session: state.session,
    allowed: state.allowed,
    save: state.save,
    select: state.select,
    invalidate: state.invalidate,
    discover: state.discover,
    emptyView: state.emptyView,
  })
  return createNativeServiceApi(state, bind)
}
