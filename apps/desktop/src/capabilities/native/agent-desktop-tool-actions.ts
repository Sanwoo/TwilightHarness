/**
 * Module: capabilities/native/agent-desktop-tool-actions
 * Responsibility: native input action methods backed by agent-desktop semantic/physical commands.
 * Boundary: validates only helper params and maps them into CLI invocations.
 */
import type { JsonValue } from '@workspace/shared/common'
import { AgentDesktopError, runAgentDesktop } from './agent-desktop-cli.ts'
import { chooseTextTarget, keyCombo, modifierArgs, secondaryActionCommand } from './agent-desktop-actions.ts'
import { clickWithHold, dragWithXa11y } from './agent-desktop-xa11y.ts'
import { actionResult, fetchWindows, requireAdWindowId, requireObservation, requireTarget, type HelperState, type Observation, type Target } from './agent-desktop-state.ts'

const numberParam = (params: Record<string, unknown>, name: string): number => {
  const value = Number(params[name])
  if (!Number.isFinite(value)) throw new AgentDesktopError('INVALID_ARGUMENT', `Missing numeric parameter: ${name}`)
  return value
}

const windowBounds = async (state: HelperState, target: Target, windowId: number): Promise<{ x: number; y: number }> => {
  const { windows } = await fetchWindows(state, target)
  const window = windows.find((item) => item.windowId === windowId)
  if (!window) throw new AgentDesktopError('WINDOW_CHANGED', 'Window is not available for coordinate input')
  return { x: window.bounds.x, y: window.bounds.y }
}

const pointerButton = (value: unknown): 'left' | 'right' | 'middle' => {
  if (value === undefined || value === 'left') return 'left'
  if (value === 'right' || value === 'middle') return value
  throw new AgentDesktopError('INVALID_ARGUMENT', 'Unsupported mouse button')
}

const holdDuration = (params: Record<string, unknown>): number | undefined => {
  if (params['holdMs'] === undefined) return undefined
  const value = Number(params['holdMs'])
  if (!Number.isInteger(value) || value < 0 || value > 5000) throw new AgentDesktopError('INVALID_ARGUMENT', 'holdMs must be an integer from 0 to 5000')
  return value
}

const pointerModifiers = (params: Record<string, unknown>): string[] => (Array.isArray(params['modifiers']) ? (params['modifiers'] as string[]) : [])

const clickElement = async (state: HelperState, target: Target, params: Record<string, unknown>, observation: Observation): Promise<JsonValue> => {
  const index = Number(params['elementIndex'])
  const ref = observation.refs[index]
  if (!ref) throw new AgentDesktopError('INVALID_ARGUMENT', 'elementIndex is absent from the selected snapshot')
  const button = pointerButton(params['mouseButton'])
  const modifiers = pointerModifiers(params)
  const holdMs = holdDuration(params)
  if (holdMs === undefined && button === 'left' && modifiers.length === 0) {
    await runAgentDesktop(state.binary, state.session, ['click', ref])
    return actionResult()
  }
  if (holdMs === undefined && button === 'right' && modifiers.length === 0) {
    await runAgentDesktop(state.binary, state.session, ['right-click', ref])
    return actionResult()
  }
  const element = observation.elements[index] as Record<string, unknown> | undefined
  const bounds = Array.isArray(element?.['bounds']) ? (element!['bounds'] as number[]) : undefined
  if (!bounds || bounds.length !== 4) throw new AgentDesktopError('NATIVE_ERROR', 'Element has no pointer bounds')
  const [x, y, width, height] = bounds
  if (holdMs !== undefined) {
    await clickWithHold([x! + width! / 2, y! + height! / 2], { button, modifiers, holdMs })
    return actionResult()
  }
  const args = ['mouse-click', '--xy', `${x! + width! / 2},${y! + height! / 2}`, '--button', button, '--headed', ...modifierArgs(modifiers)]
  await runAgentDesktop(state.binary, state.session, args)
  return actionResult()
}

const click = async (state: HelperState, target: Target, params: Record<string, unknown>): Promise<JsonValue> => {
  if ('elementIndex' in params) {
    const observation = requireObservation(state, String(params['appHandle'] ?? ''), params['snapshotId'])
    return clickElement(state, target, params, observation)
  }
  const windowId = numberParam(params, 'windowId')
  const x = numberParam(params, 'x')
  const y = numberParam(params, 'y')
  const button = pointerButton(params['mouseButton'])
  const holdMs = holdDuration(params)
  if (holdMs !== undefined) {
    const origin = await windowBounds(state, target, windowId)
    await clickWithHold([origin.x + x, origin.y + y], { button, modifiers: pointerModifiers(params), holdMs })
    return actionResult()
  }
  const adWindowId = await requireAdWindowId(state, target, windowId)
  const args = ['mouse-click', '--window-id', adWindowId, '--window-xy', `${x},${y}`, ...(params['mouseButton'] === undefined ? [] : ['--button', button]), ...modifierArgs(params['modifiers'])]
  await runAgentDesktop(state.binary, state.session, args)
  return actionResult()
}

const setValue = async (state: HelperState, params: Record<string, unknown>): Promise<JsonValue> => {
  const appHandle = String(params['appHandle'] ?? '')
  const observation = requireObservation(state, appHandle, params['snapshotId'])
  const ref = observation.refs[Number(params['elementIndex'])]
  if (!ref) throw new AgentDesktopError('INVALID_ARGUMENT', 'elementIndex is absent from the selected snapshot')
  await runAgentDesktop(state.binary, state.session, ['set-value', ref, '--stdin'], { input: String(params['value'] ?? '') })
  return actionResult()
}

const typeText = async (state: HelperState, target: Target, params: Record<string, unknown>): Promise<JsonValue> => {
  const appHandle = String(params['appHandle'] ?? '')
  const observation = typeof params['snapshotId'] === 'string' ? requireObservation(state, appHandle, params['snapshotId']) : state.lastObservation.get(appHandle)
  if (!observation) throw new AgentDesktopError('STALE_SNAPSHOT', 'Observation is missing; read fresh getState')
  const ref = chooseTextTarget(observation.elements, observation.snapshotId, observation.refs)
  if (!ref) throw new AgentDesktopError('WINDOW_CHANGED', 'No focused or editable text target in the last observation')
  const text = String(params['text'] ?? '')
  const bytes = Buffer.byteLength(text)
  if (bytes <= 9000) {
    await runAgentDesktop(state.binary, state.session, ['type', ref, '--stdin'], { input: text, timeoutMs: 5000 + 30 * text.length })
    return actionResult()
  }
  let offset = 0
  while (offset < text.length) {
    let end = Math.min(offset + 3000, text.length)
    while (end < text.length && Buffer.byteLength(text.slice(offset, end)) > 9000) end -= 1
    await runAgentDesktop(state.binary, state.session, ['type', ref, '--stdin'], { input: text.slice(offset, end), timeoutMs: 15000 })
    offset = end
  }
  return actionResult()
}

const pressKey = async (state: HelperState, target: Target, params: Record<string, unknown>): Promise<JsonValue> => {
  const windowId = numberParam(params, 'windowId')
  const adWindowId = await requireAdWindowId(state, target, windowId)
  const modifiers = Array.isArray(params['modifiers']) ? (params['modifiers'] as string[]) : []
  const combo = keyCombo(String(params['key'] ?? ''), modifiers)
  if (!combo) throw new AgentDesktopError('INVALID_ARGUMENT', 'Missing key')
  await runAgentDesktop(state.binary, state.session, ['press', combo, '--app', target.name, '--window-id', adWindowId])
  return actionResult()
}

const performSecondaryAction = async (state: HelperState, target: Target, params: Record<string, unknown>): Promise<JsonValue> => {
  const appHandle = String(params['appHandle'] ?? '')
  const observation = requireObservation(state, appHandle, params['snapshotId'])
  const action = String(params['action'] ?? '')
  const normalized = action
    .trim()
    .toLowerCase()
    .replace(/^ax/u, '')
    .replace(/[\s_-]+/gu, '')
  if (normalized === 'raise') {
    const windowId = observation.windowId
    const args = ['focus-window', '--app', target.name, '--headed', ...(windowId === null ? [] : ['--window-id', await requireAdWindowId(state, target, windowId)])]
    await runAgentDesktop(state.binary, state.session, args)
    return actionResult()
  }
  const command = secondaryActionCommand(action)
  if (!command) throw new AgentDesktopError('NATIVE_ERROR', 'Action is missing or unsupported by agent-desktop')
  const ref = observation.refs[Number(params['elementIndex'])]
  if (!ref) throw new AgentDesktopError('INVALID_ARGUMENT', 'elementIndex is absent from the selected snapshot')
  await runAgentDesktop(state.binary, state.session, [command, ref])
  return actionResult()
}

const scroll = async (state: HelperState, target: Target, params: Record<string, unknown>): Promise<JsonValue> => {
  const dx = Number(params['deltaLinesX'] ?? 0)
  const dy = Number(params['deltaLinesY'] ?? 0)
  if (!Number.isInteger(dx) || !Number.isInteger(dy) || Math.abs(dx) > 10 || Math.abs(dy) > 10 || (dx === 0 && dy === 0))
    throw new AgentDesktopError('INVALID_ARGUMENT', 'Scroll requires nonzero line deltas within -10...10')
  const windowId = numberParam(params, 'windowId')
  const origin = await windowBounds(state, target, windowId)
  const x = origin.x + numberParam(params, 'x')
  const y = origin.y + numberParam(params, 'y')
  await runAgentDesktop(state.binary, state.session, ['mouse-wheel', '--x', String(Math.round(x)), '--y', String(Math.round(y)), '--dx', String(dx), '--dy', String(dy), '--headed'])
  return actionResult()
}

const drag = async (state: HelperState, target: Target, params: Record<string, unknown>): Promise<JsonValue> => {
  const windowId = numberParam(params, 'windowId')
  const origin = await windowBounds(state, target, windowId)
  const point = (prefix: string): [number, number] => [origin.x + numberParam(params, `${prefix}X`), origin.y + numberParam(params, `${prefix}Y`)]
  const duration = Number(params['durationMs'] ?? 400)
  if (!Number.isFinite(duration) || duration < 1 || duration > 5000) throw new AgentDesktopError('INVALID_ARGUMENT', 'Drag durationMs must be 1...5000')
  const button = pointerButton(params['mouseButton'])
  const modifiers = Array.isArray(params['modifiers']) ? (params['modifiers'] as string[]) : []
  await dragWithXa11y(point('from'), point('to'), { button, modifiers, durationMs: duration })
  return actionResult()
}

const activate = async (state: HelperState, target: Target, params: Record<string, unknown>): Promise<JsonValue> => {
  void params
  await runAgentDesktop(state.binary, state.session, ['focus-window', '--app', target.name, '--headed'])
  return actionResult()
}

const show = async (state: HelperState, target: Target, params: Record<string, unknown>): Promise<JsonValue> => {
  const args = ['restore', '--app', target.name, ...(params['windowId'] === undefined ? [] : ['--window-id', await requireAdWindowId(state, target, numberParam(params, 'windowId'))])]
  try {
    await runAgentDesktop(state.binary, state.session, args)
  } catch (error: unknown) {
    if (!(error instanceof AgentDesktopError) || error.code !== 'POLICY_DENIED') throw error
    await runAgentDesktop(state.binary, state.session, [...args, '--headed'])
  }
  return actionResult()
}

/** Dispatch mutating native action methods. */
export const handleNativeActionMethod = async (state: HelperState, method: string, params: Record<string, unknown>): Promise<JsonValue> => {
  const appHandle = String(params['appHandle'] ?? '')
  const target = requireTarget(state, appHandle)
  switch (method) {
    case 'click':
      return click(state, target, params)
    case 'setValue':
      return setValue(state, params)
    case 'performSecondaryAction':
      return performSecondaryAction(state, target, params)
    case 'typeText':
      return typeText(state, target, params)
    case 'pressKey':
      return pressKey(state, target, params)
    case 'scroll':
      return scroll(state, target, params)
    case 'drag':
      return drag(state, target, params)
    case 'activate':
      return activate(state, target, params)
    case 'show':
      return show(state, target, params)
    default:
      throw new AgentDesktopError('UNSUPPORTED', method)
  }
}
