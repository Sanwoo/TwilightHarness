/** Main acknowledgement barrier: rejected persistence stays fatal and stops further Pi operations. */
import type { PiOperation, PiResponse } from './runtime-protocol.ts'
import type { PiRequestState } from './pi-runtime-types.ts'

/** Send one operation to main and latch any rejected acknowledgement as a fatal stop. */
export const requestFromMain = async (state: PiRequestState, operation: PiOperation): Promise<PiResponse> => {
  if (state.fatal) throw new Error('Main persistence acknowledgement failed')
  try {
    return await state.options.request(operation)
  } catch {
    state.fatal = true
    state.stopped = true
    throw new Error('Main persistence acknowledgement failed')
  }
}
