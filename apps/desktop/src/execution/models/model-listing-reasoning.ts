/** Normalize mainstream provider model-listing reasoning schemas into Pi thinking-level capabilities. */
import { PI_THINKING_LEVELS, type ModelProvider, type ModelReasoningCapability, type PiThinkingLevel, type ThinkingLevelMap } from '@workspace/shared/capabilities'
import type { ListedAnthropicEffort, ListedRow } from './model-listing-schema.ts'
import { normalizeListedReasoning } from './model-listing-schema.ts'
import { builtinReasoning, fallbackBuiltinReasoning, type BuiltinProviderId, type CatalogReasoning } from './model-listing-catalogs.ts'

type ListedReasoningObject = Exclude<NonNullable<Exclude<ListedRow['reasoning'], boolean>>, null>
type ListedReasoningValue = boolean | null | ListedReasoningObject | undefined
type ListedResult = { reasoning: boolean; capability?: ModelReasoningCapability }
type ReasoningSignal = { kind: 'off' } | { kind: 'coarse' } | { kind: 'table'; capability: ModelReasoningCapability } | { kind: 'controls'; info: ListedReasoningObject }

const unavailableLevels = (): ThinkingLevelMap => ({
  off: null,
  minimal: null,
  low: null,
  medium: null,
  high: null,
  xhigh: null,
  max: null,
})

const emptyCapability = (): ModelReasoningCapability => ({ levels: [], map: unavailableLevels() })

const completeCapability = (levelInput: readonly PiThinkingLevel[], source: ThinkingLevelMap, defaultInput?: PiThinkingLevel): ModelReasoningCapability => {
  const included = new Set(levelInput)
  const levels = PI_THINKING_LEVELS.filter((level) => {
    if (!included.has(level)) return false
    const mapped = source[level]
    if (mapped === null) return false
    return level === 'xhigh' || level === 'max' ? typeof mapped === 'string' : true
  })
  const map: ThinkingLevelMap = {}
  for (const level of PI_THINKING_LEVELS) {
    if (!levels.includes(level)) {
      map[level] = null
      continue
    }
    if (level === 'off') {
      if (typeof source.off === 'string') map.off = source.off
      continue
    }
    map[level] = typeof source[level] === 'string' ? source[level] : level
  }
  const defaultLevel = defaultInput && levels.includes(defaultInput) ? defaultInput : undefined
  return { levels, map, ...(defaultLevel ? { default: defaultLevel } : {}) }
}

const effortToPiLevel = (value: string): PiThinkingLevel | undefined => {
  const normalized = value.trim().toLowerCase()
  if (!normalized) return undefined
  if (normalized === 'none' || normalized === 'disabled') return 'off'
  return PI_THINKING_LEVELS.find((level) => level === normalized)
}

const effortValues = (values: readonly (string | null)[] | null | undefined): string[] | undefined => {
  if (!Array.isArray(values)) return undefined
  return values.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
}

const nestedDefault = (info: ListedReasoningObject) => (typeof info.default === 'object' && info.default !== null ? info.default : undefined)

const reasoningFlags = (info: ListedReasoningObject) => {
  const control = typeof info.control === 'string' ? info.control.toLowerCase() : ''
  const nested = nestedDefault(info)
  return {
    mandatory: info.mandatory === true || control === 'always_on',
    toggle: info.toggle === true || control === 'toggle' || control === 'adaptive',
    defaultEnabled: info.default_enabled === true ? true : info.default_enabled === false ? false : undefined,
    defaultDisables: nested?.type === 'toggle' && nested.value === false,
  }
}

const defaultEffortValue = (info: ListedReasoningObject): string | undefined => {
  if (typeof info.default_effort === 'string') return info.default_effort
  const nested = nestedDefault(info)
  return nested?.type === 'effort' && typeof nested.value === 'string' ? nested.value : undefined
}

const defaultReasoningLevel = (info: ListedReasoningObject, flags: ReturnType<typeof reasoningFlags>): PiThinkingLevel | undefined => {
  if (flags.defaultEnabled === false || flags.defaultDisables) return 'off'
  const raw = defaultEffortValue(info)
  const level = raw ? effortToPiLevel(raw) : undefined
  return level === 'off' ? (flags.defaultEnabled === true ? undefined : 'off') : level
}

const withDefault = (capability: ModelReasoningCapability, defaultLevel: PiThinkingLevel | undefined): ModelReasoningCapability =>
  completeCapability(capability.levels, capability.map, defaultLevel ?? capability.default)

const buildAllEffortsCapability = (info: ListedReasoningObject): ModelReasoningCapability => {
  const flags = reasoningFlags(info)
  const canDisable = !flags.mandatory
  const levels = PI_THINKING_LEVELS.filter((level) => level !== 'off' || canDisable)
  const map: ThinkingLevelMap = {}
  for (const level of PI_THINKING_LEVELS) map[level] = level === 'off' ? (canDisable ? 'none' : null) : level
  return withDefault(completeCapability(levels, map), defaultReasoningLevel(info, flags))
}

const buildExplicitEffortsCapability = (info: ListedReasoningObject, efforts: readonly string[]): ModelReasoningCapability => {
  const flags = reasoningFlags(info)
  const known = new Set(efforts.flatMap((effort) => effortToPiLevel(effort) ?? []))
  const canDisable = !flags.mandatory && (known.has('off') || flags.toggle || info.mandatory === false || info.default_enabled === false || flags.defaultDisables)
  const levels = PI_THINKING_LEVELS.filter((level) => (level === 'off' ? canDisable : known.has(level)))
  const map: ThinkingLevelMap = {}
  const rawOff = efforts.find((effort) => effortToPiLevel(effort) === 'off')
  if (flags.mandatory || !canDisable) map.off = null
  else if (rawOff !== undefined) map.off = rawOff.trim()
  for (const level of PI_THINKING_LEVELS) {
    if (level === 'off') continue
    const raw = efforts.find((effort) => effortToPiLevel(effort) === level)
    map[level] = raw !== undefined ? raw.trim() : null
  }
  return withDefault(completeCapability(levels, map), defaultReasoningLevel(info, flags))
}

const capabilityFromReasoningObject = (info: ListedReasoningObject): ModelReasoningCapability => {
  if (info.supported_efforts === null) return buildAllEffortsCapability(info)
  const supportedEfforts = effortValues(info.supported_efforts)
  if (supportedEfforts !== undefined) return buildExplicitEffortsCapability(info, supportedEfforts)
  const effort = effortValues(info.effort)
  if (effort !== undefined) return buildExplicitEffortsCapability(info, effort)
  return applyControls(emptyCapability(), [info])
}

const hasEffortTable = (info: ListedReasoningObject): boolean => info.supported_efforts !== undefined || Array.isArray(info.effort)

const hasControlFields = (info: ListedReasoningObject): boolean =>
  info.toggle !== undefined || info.mandatory !== undefined || info.default_enabled !== undefined || info.default_effort !== undefined || info.default !== undefined || info.control !== undefined

const classifyReasoning = (value: ListedReasoningValue): ReasoningSignal | undefined => {
  if (value === undefined || value === null) return undefined
  if (value === false) return { kind: 'off' }
  if (value === true) return { kind: 'coarse' }
  if (value.supported === false) return { kind: 'off' }
  if (hasEffortTable(value)) return { kind: 'table', capability: capabilityFromReasoningObject(value) }
  if (hasControlFields(value)) return { kind: 'controls', info: value }
  return { kind: 'coarse' }
}

const hasControlDefaultSignal = (info: ListedReasoningObject, flags: ReturnType<typeof reasoningFlags>): boolean =>
  flags.defaultEnabled !== undefined || flags.defaultDisables || defaultEffortValue(info) !== undefined

const applyControls = (capability: ModelReasoningCapability, controls: readonly ListedReasoningObject[]): ModelReasoningCapability => {
  if (!controls.length) return capability
  let mandatory = false
  let canDisable = false
  let hasDefault = false
  let defaultLevel: PiThinkingLevel | undefined
  for (const info of controls) {
    const flags = reasoningFlags(info)
    if (flags.mandatory) mandatory = true
    else if (flags.toggle || info.mandatory === false || info.default_enabled === false || flags.defaultDisables) canDisable = true
    if (!hasDefault && hasControlDefaultSignal(info, flags)) {
      hasDefault = true
      defaultLevel = defaultReasoningLevel(info, flags)
    }
  }
  const source: ThinkingLevelMap = { ...capability.map }
  if (mandatory) source.off = null
  else if (canDisable && source.off === null) delete source.off
  const includeOff = !mandatory && (capability.levels.includes('off') || canDisable)
  const levels = PI_THINKING_LEVELS.filter((level) => (level === 'off' ? includeOff : capability.levels.includes(level)))
  return completeCapability(levels, source, hasDefault ? defaultLevel : capability.default)
}

const capabilityFromBoolean = (base: CatalogReasoning | undefined): ModelReasoningCapability =>
  base?.reasoning && base.capability ? completeCapability(base.capability.levels, base.capability.map, base.capability.default) : emptyCapability()

const API_REASONING_KEYS: Record<ModelProvider['api'], readonly string[]> = {
  'openai-completions': ['chat-completions', 'openai-completions', 'completions', 'openai'],
  'openai-responses': ['responses', 'openai-responses'],
  'anthropic-messages': ['messages', 'anthropic-messages', 'anthropic'],
}

const apiReasoningOverride = (row: ListedRow, api: ModelProvider['api']): ListedReasoningValue => {
  if (!row.api || typeof row.api !== 'object' || Array.isArray(row.api)) return undefined
  for (const key of API_REASONING_KEYS[api]) {
    const entry = (row.api as Record<string, unknown>)[key]
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const capabilities = (entry as Record<string, unknown>).capabilities
    if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities)) continue
    const reasoning = normalizeListedReasoning((capabilities as Record<string, unknown>).reasoning)
    if (reasoning !== undefined) return reasoning
  }
  return undefined
}

const anthropicEffortLevels = (effort: ListedAnthropicEffort): PiThinkingLevel[] => PI_THINKING_LEVELS.filter((level) => level !== 'off' && effort[level]?.supported === true)

const anthropicSignal = (row: ListedRow, base: CatalogReasoning | undefined): ReasoningSignal | undefined => {
  const effort = row.capabilities?.effort
  const thinking = row.capabilities?.thinking
  if (!effort && !thinking) return undefined
  const effortLevels = effort ? anthropicEffortLevels(effort) : []
  if (effort?.supported !== true && thinking?.supported !== true && !effortLevels.length) return { kind: 'off' }
  const baseCapability = base?.reasoning && base.capability ? base.capability : undefined
  const nonOffLevels = effortLevels.length ? effortLevels : (baseCapability?.levels.filter((level) => level !== 'off') ?? [])
  const offAllowed = thinking?.types?.disabled?.supported ?? baseCapability?.levels.includes('off') ?? false
  const map: ThinkingLevelMap = {}
  for (const level of PI_THINKING_LEVELS) {
    if (level === 'off') continue
    if (!nonOffLevels.includes(level)) {
      map[level] = null
      continue
    }
    const baseValue = baseCapability?.map[level]
    map[level] = effortLevels.length ? level : typeof baseValue === 'string' ? baseValue : level
  }
  if (offAllowed) {
    if (!effortLevels.length && typeof baseCapability?.map.off === 'string') map.off = baseCapability.map.off
  } else map.off = null
  const levels = PI_THINKING_LEVELS.filter((level) => (level === 'off' ? offAllowed : nonOffLevels.includes(level)))
  return { kind: 'table', capability: completeCapability(levels, map, baseCapability?.default) }
}

const listFieldSignal = (row: ListedRow): ReasoningSignal | undefined => {
  const capabilities = row.capabilities
  const rawList = capabilities?.reasoning_effort ?? capabilities?.supports?.reasoning_effort ?? row.reasoning_efforts
  const list = Array.isArray(rawList) ? rawList : undefined
  const rawDefault = capabilities?.default_reasoning_effort ?? row.default_reasoning_effort ?? undefined
  const defaultEffort = typeof rawDefault === 'string' && rawDefault.trim().length > 0 ? rawDefault : undefined
  if (list !== undefined || defaultEffort !== undefined) {
    const info: ListedReasoningObject = {
      supported: true,
      ...(list !== undefined ? { effort: list } : {}),
      ...(defaultEffort !== undefined ? { default_effort: defaultEffort } : {}),
      ...(defaultEffort !== undefined && effortToPiLevel(defaultEffort) === 'off' ? { default_enabled: false } : {}),
    }
    return list !== undefined ? { kind: 'table', capability: capabilityFromReasoningObject(info) } : { kind: 'controls', info }
  }
  if (capabilities?.supports?.adaptive_thinking === true) return { kind: 'coarse' }
  return undefined
}

const supportedParameter = (value: unknown, names: readonly string[]): boolean => {
  if (Array.isArray(value)) return value.some((entry) => typeof entry === 'string' && names.includes(entry))
  if (typeof value !== 'object' || value === null) return false
  return names.some((name) => (value as Record<string, unknown>)[name] === true)
}

const reasoningOptionsSignal = (row: ListedRow): ReasoningSignal | undefined => {
  const list = Array.isArray(row.reasoning_options) ? row.reasoning_options : undefined
  const tagged = Array.isArray(row.tags) && row.tags.some((tag) => typeof tag === 'string' && tag.toLowerCase() === 'reasoning')
  const effortOption = list?.find((option) => option.type === 'effort')
  const effort = effortOption && Array.isArray(effortOption.values) ? effortOption.values.filter((value): value is string => typeof value === 'string' && value.trim().length > 0) : undefined
  const toggle = list?.some((option) => option.type === 'toggle') === true
  const budget = list?.some((option) => option.type === 'budget' || option.type === 'budget_tokens' || option.budget_tokens !== undefined) === true
  if (effort && effort.length > 0) {
    return { kind: 'table', capability: capabilityFromReasoningObject({ supported: true, effort, ...(toggle ? { toggle: true } : {}) }) }
  }
  if (toggle) return { kind: 'controls', info: { supported: true, toggle: true } }
  if (budget || tagged) return { kind: 'coarse' }
  return undefined
}

const withRowDefault = (row: ListedRow, capability: ModelReasoningCapability): ModelReasoningCapability => {
  if (capability.default !== undefined) return capability
  const raw = row.capabilities?.default_reasoning_effort ?? row.default_reasoning_effort
  if (typeof raw !== 'string' || !raw.trim()) return capability
  return withDefault(capability, effortToPiLevel(raw))
}

const rowReasoning = (row: ListedRow, base: CatalogReasoning | undefined, api: ModelProvider['api']): ListedResult | undefined => {
  let table: ModelReasoningCapability | undefined
  const controls: ListedReasoningObject[] = []
  let coarse = false
  let off = false
  const consider = (signal: ReasoningSignal | undefined): void => {
    if (!signal) return
    if (signal.kind === 'off') {
      off = true
      return
    }
    if (signal.kind === 'coarse') {
      coarse = true
      return
    }
    if (signal.kind === 'controls') {
      controls.push(signal.info)
      return
    }
    if (!table) table = signal.capability
  }
  consider(classifyReasoning(apiReasoningOverride(row, api)))
  consider(classifyReasoning(row.reasoning))
  consider(classifyReasoning(row.capabilities?.reasoning))
  consider(listFieldSignal(row))
  consider(anthropicSignal(row, base))
  consider(reasoningOptionsSignal(row))
  if (typeof row.thinking === 'boolean') consider(row.thinking ? { kind: 'coarse' } : { kind: 'off' })
  if (supportedParameter(row.supported_parameters, ['reasoning', 'reasoning_effort'])) coarse = true
  const finish = (capability: ModelReasoningCapability): ModelReasoningCapability => withRowDefault(row, applyControls(capability, controls))
  if (table) return { reasoning: true, capability: finish(table) }
  if ((coarse || off || controls.length > 0) && base?.reasoning) return { reasoning: true, capability: finish(capabilityFromBoolean(base)) }
  if (controls.length > 0 || coarse) return { reasoning: true, capability: finish(emptyCapability()) }
  return off ? { reasoning: false } : undefined
}

/** Resolve one listed model using provider-specific hints, spec-shaped fallbacks, and Pi catalog defaults. */
export const resolveListingReasoning = (provider: BuiltinProviderId | undefined, row: ListedRow, id: string, api: ModelProvider['api']): ListedResult => {
  const specific = builtinReasoning(provider, id)
  const fallback = specific ?? (provider === undefined ? fallbackBuiltinReasoning(id) : undefined)
  const explicit = rowReasoning(row, fallback, api)
  if (explicit) return explicit
  if (fallback) return fallback
  return { reasoning: false }
}
