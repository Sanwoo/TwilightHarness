/**
 * Module: capabilities/native/agent-desktop-xa11y
 * Responsibility: low-level synthetic pointer input missing from agent-desktop semantic commands.
 * Boundary: only pointer primitives; AX observation and action dispatch stay in agent-desktop adapter.
 */
import { inputSim } from '@crowecawcaw/xa11y'

type PointerButton = 'left' | 'right' | 'middle'

export interface PointerSimulator {
  moveTo: (target: [number, number]) => Promise<void>
  mouseDown: (button?: PointerButton) => Promise<void>
  mouseUp: (button?: PointerButton) => Promise<void>
  keyDown: (key: string) => Promise<void>
  keyUp: (key: string) => Promise<void>
  drag: (start: [number, number], end: [number, number], options: { button: PointerButton; held: string[]; duration: number }) => Promise<void>
}

export interface HoldClickOptions {
  button: PointerButton
  modifiers: readonly string[]
  holdMs: number
}

interface ActiveHold {
  controller: AbortController
  done: Promise<void>
}

const heldKey = (modifier: string): string | undefined => {
  if (modifier === 'command') return 'Meta'
  if (modifier === 'control') return 'Ctrl'
  if (modifier === 'option') return 'Alt'
  if (modifier === 'shift') return 'Shift'
  return undefined
}

const heldKeys = (modifiers: readonly string[]): string[] =>
  modifiers.flatMap((modifier) => {
    const key = heldKey(modifier)
    if (key === undefined) throw new Error(`Unsupported pointer modifier: ${modifier}`)
    return [key]
  })

const cancelled = (): Error => new Error('Helper operation cancelled')

const waitForHold = (milliseconds: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(cancelled())
      return
    }
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      Math.max(0, milliseconds),
    )
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(cancelled())
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })

let activeHold: ActiveHold | undefined

/** Abort an in-flight held pointer gesture and wait for its balanced button/key release. */
export const cancelActiveXa11yAction = async (): Promise<void> => {
  if (!activeHold) return
  activeHold.controller.abort()
  await activeHold.done.catch(() => {})
}

/** Click one screen point with a precise press-to-release duration and balanced modifier cleanup. */
export const clickWithHold = async (
  point: readonly [number, number],
  options: HoldClickOptions,
  dependencies: { simulator?: PointerSimulator; wait?: (milliseconds: number, signal: AbortSignal) => Promise<void> } = {},
): Promise<void> => {
  if (!Number.isInteger(options.holdMs) || options.holdMs < 0 || options.holdMs > 5000) throw new Error('holdMs must be an integer from 0 to 5000')
  const keys = heldKeys(options.modifiers)
  const controller = new AbortController()
  const simulator = dependencies.simulator ?? inputSim()
  const wait = dependencies.wait ?? waitForHold
  const done = (async (): Promise<void> => {
    const pressed: string[] = []
    let down = false
    let primary: unknown
    const release = async (): Promise<unknown[]> => {
      const errors: unknown[] = []
      if (down) {
        await simulator.mouseUp(options.button).catch((error: unknown): void => {
          errors.push(error)
        })
      }
      for (const key of pressed.reverse()) {
        await simulator.keyUp(key).catch((error: unknown): void => {
          errors.push(error)
        })
      }
      return errors
    }
    try {
      if (controller.signal.aborted) throw cancelled()
      await simulator.moveTo([point[0], point[1]])
      for (const key of keys) {
        if (controller.signal.aborted) throw cancelled()
        await simulator.keyDown(key)
        pressed.push(key)
      }
      if (controller.signal.aborted) throw cancelled()
      await simulator.mouseDown(options.button)
      down = true
      await wait(options.holdMs, controller.signal)
    } catch (error: unknown) {
      primary = error
    }
    const releaseErrors = await release()
    if (primary !== undefined) throw primary
    if (releaseErrors.length > 0) throw releaseErrors[0]
  })()
  activeHold = { controller, done }
  try {
    await done
  } finally {
    if (activeHold?.done === done) activeHold = undefined
  }
}

/** Drag between two screen points using xa11y's native input simulator. */
export const dragWithXa11y = async (start: readonly [number, number], end: readonly [number, number], options: { button: string; modifiers: readonly string[]; durationMs: number }): Promise<void> => {
  const button: PointerButton = options.button === 'right' ? 'right' : options.button === 'middle' ? 'middle' : 'left'
  await inputSim().drag([start[0], start[1]], [end[0], end[1]], { button, held: heldKeys(options.modifiers), duration: options.durationMs })
}
