/**
 * Module: capabilities/native/agent-desktop-actions
 * Responsibility: snapshot tree projection, screenshot normalization and action argument mapping.
 * Boundary: pure JSON transformations over agent-desktop envelopes and Native DTO shapes.
 */
import type { JsonValue } from '@workspace/shared/common'

export interface SnapshotNode {
  role?: string
  name?: string
  value?: unknown
  description?: string
  ref_id?: string
  bounds?: { x?: number; y?: number; width?: number; height?: number }
  available_actions?: string[]
  states?: string[]
  children?: SnapshotNode[]
  identifier?: string
}

export interface SnapshotProjection {
  snapshotId: string
  tree: string
  elements: JsonValue[]
  refs: string[]
  truncated: boolean
  complete: boolean
}

const record = (value: unknown): Record<string, unknown> => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {})

const nodeBounds = (bounds: SnapshotNode['bounds']): [number, number, number, number] | null => {
  if (!bounds) return null
  const values = [bounds.x, bounds.y, bounds.width, bounds.height]
  return values.every((value) => typeof value === 'number' && Number.isFinite(value)) ? [bounds.x!, bounds.y!, bounds.width!, bounds.height!] : null
}

const stringList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [])

const elementRecord = (node: SnapshotNode, index: number, role: string, states: string[], actions: string[], bounds: [number, number, number, number] | null): JsonValue => ({
  index,
  role,
  title: typeof node.name === 'string' ? node.name : null,
  value: typeof node.value === 'string' || typeof node.value === 'number' || typeof node.value === 'boolean' ? node.value : null,
  description: typeof node.description === 'string' ? node.description : null,
  identifier: typeof node.identifier === 'string' ? node.identifier : null,
  bounds,
  actions: actions.filter((action) => !['Press', 'Pick', 'ShowMenu', 'ScrollToVisible'].includes(action)),
  enabled: !states.includes('disabled'),
  valueWritable: actions.includes('SetValue') ? true : null,
  selectionWritable: null,
  selected: states.includes('selected') ? true : null,
  selectedText: null,
  selectedRange: null,
  states,
})

const nodeLine = (node: SnapshotNode, role: string, index: number | undefined, states: string[], actions: string[], bounds: [number, number, number, number] | null, details: boolean): string => {
  const suffix = [
    states.includes('focused') ? ' focused' : '',
    states.includes('disabled') ? ' disabled' : '',
    actions.length > 0 ? ` actions=[${actions.join(',')}]` : '',
    details && bounds ? ` bounds=[${bounds.join(',')}]` : '',
  ].join('')
  return `- ${index === undefined ? '' : `[${index}] `}${role}${typeof node.name === 'string' ? ` ${JSON.stringify(node.name)}` : ''}${node.value === undefined ? '' : ` = ${JSON.stringify(node.value)}`}${suffix}`
}

/** Project an agent-desktop snapshot tree into model text, indexed elements and action refs. */
export const projectSnapshot = (data: Record<string, unknown>, options: { maxElements: number; maxDepth: number; details: boolean }): SnapshotProjection => {
  const snapshotId = typeof data['snapshot_id'] === 'string' ? data['snapshot_id'] : ''
  const root = record(data['tree']) as SnapshotNode
  const lines = [`AX scope=application offsets=UTF-16${options.details ? ' bounds=global-points' : ''}`]
  const elements: JsonValue[] = []
  const refs: string[] = []
  let truncated = data['complete'] === false
  const walk = (node: SnapshotNode, level: number, depth: number): void => {
    if (elements.length >= options.maxElements || depth > options.maxDepth) {
      truncated = true
      return
    }
    const role = typeof node.role === 'string' ? node.role : 'AXUnknown'
    const states = stringList(node.states)
    const actions = stringList(node.available_actions)
    const bounds = nodeBounds(node.bounds)
    const ref = typeof node.ref_id === 'string' && node.ref_id.length > 0 ? node.ref_id : undefined
    const index = ref ? elements.length : undefined
    if (index !== undefined && ref) {
      refs[index] = ref
      elements.push(elementRecord(node, index, role, states, actions, bounds))
    }
    lines.push(`${'  '.repeat(level)}${nodeLine(node, role, index, states, actions, bounds, options.details)}`)
    for (const child of node.children ?? []) walk(child, level + 1, depth + 1)
  }
  walk(root, 0, 0)
  return { snapshotId, tree: lines.join('\n').slice(0, 2_000_000), elements, refs, truncated, complete: data['complete'] !== false }
}

/** Choose the ref for window-level typing from focused or editable nodes in the last observation. */
export const chooseTextTarget = (elements: readonly JsonValue[], snapshotId: string, refs: readonly string[]): string | undefined => {
  const candidates = elements.map((value) => record(value)).filter((value) => typeof value['index'] === 'number')
  const focused = candidates.find((value) => Array.isArray(value['states']) && (value['states'] as unknown[]).includes('focused'))
  const editable = candidates.find((value) => /textfield|textarea|searchfield|combobox|axtext|axsearch|axcombo/iu.test(String(value['role'] ?? '')))
  const chosen = focused ?? editable
  const index = typeof chosen?.['index'] === 'number' ? chosen['index'] : undefined
  if (index === undefined) return undefined
  return refs[index] ?? `@${snapshotId}:e${index}`
}

/** Normalize agent-desktop screenshot envelope variants into base64 PNG bytes and dimensions. */
export const normalizeScreenshot = (data: unknown): { data: string; pixelWidth: number; pixelHeight: number } => {
  const value = record(data)
  const encoded =
    typeof data === 'string'
      ? data
      : typeof value['data'] === 'string'
        ? value['data']
        : typeof value['base64'] === 'string'
          ? value['base64']
          : typeof value['image'] === 'string'
            ? value['image']
            : ''
  if (!encoded) throw new Error('agent-desktop screenshot returned no PNG data')
  const base64 = encoded.replace(/^data:image\/png;base64,/u, '')
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length < 24 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('agent-desktop screenshot returned an invalid PNG payload')
  const pixelWidth = typeof value['pixelWidth'] === 'number' ? value['pixelWidth'] : typeof value['width'] === 'number' ? value['width'] : bytes.readUInt32BE(16)
  const pixelHeight = typeof value['pixelHeight'] === 'number' ? value['pixelHeight'] : typeof value['height'] === 'number' ? value['height'] : bytes.readUInt32BE(20)
  return { data: base64, pixelWidth, pixelHeight }
}

/** Map Twilight modifier names to agent-desktop CLI flags. */
export const modifierArgs = (modifiers: unknown): string[] => {
  if (!Array.isArray(modifiers)) return []
  return modifiers.flatMap((value): string[] => {
    const name = value === 'command' ? 'cmd' : value === 'control' ? 'ctrl' : value === 'option' ? 'alt' : value === 'shift' ? 'shift' : value === 'fn' ? '' : String(value)
    return name ? ['--modifiers', name] : []
  })
}

/** Compose a normalized Twilight key and modifier list into an agent-desktop key combo. */
export const keyCombo = (key: string, modifiers: readonly string[]): string => {
  const mapped = modifiers.flatMap((name) => (name === 'command' ? ['cmd'] : name === 'control' ? ['ctrl'] : name === 'option' ? ['alt'] : name === 'shift' ? ['shift'] : name === 'fn' ? [] : [name]))
  return [...mapped, key].join('+')
}

/** Normalize a semantic secondary action name before matching agent-desktop commands. */
export const normalizeSecondaryAction = (action: string): string =>
  action
    .trim()
    .toLowerCase()
    .replace(/^ax/u, '')
    .replace(/[\s_-]+/gu, '')

/** Resolve semantic secondary actions into supported agent-desktop commands. */
export const secondaryActionCommand = (action: string): string | undefined => {
  const normalized = normalizeSecondaryAction(action)
  if (normalized === 'press' || normalized === 'pick') return 'click'
  if (normalized === 'showmenu' || normalized === 'rightclick') return 'right-click'
  if (normalized === 'scrolltovisible' || normalized === 'scrollto') return 'scroll-to'
  if (normalized === 'expand') return 'expand'
  if (normalized === 'collapse') return 'collapse'
  if (normalized === 'toggle') return 'toggle'
  if (normalized === 'check') return 'check'
  if (normalized === 'uncheck') return 'uncheck'
  if (normalized === 'focus') return 'focus'
  if (normalized === 'select') return 'select'
  return undefined
}
