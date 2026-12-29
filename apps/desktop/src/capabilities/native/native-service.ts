import type { ProcessHost } from '../../platform/process/process-host.ts'
import type { NativeService } from './native-contracts.ts'
import { createNativeBinding } from './native-binding.ts'
import { createNativeServiceState } from './native-service-state.ts'
import { createNativeServiceApi } from './native-service-api.ts'

export type { NativeBinding, NativeService } from './native-contracts.ts'

/**
 * Module: capabilities/native/native-service
 * Responsibility: service lifecycle, catalog and session admission.
 * Boundary: Electron/auth policy stays in app; binding implementation lives in native-binding.
 */
/** Profile-local native service without an application permission store; macOS system permissions gate access. */
export const openNativeService = (options: { directory: string; processes: ProcessHost; changed: () => void }): NativeService => {
  const state = createNativeServiceState(options)
  const bind: NativeService['bind'] = createNativeBinding({
    options,
    queue: state.queue,
    session: state.session,
    select: state.select,
    invalidate: state.invalidate,
    discover: state.discover,
    emptyView: state.emptyView,
  })
  return createNativeServiceApi(state, bind)
}
