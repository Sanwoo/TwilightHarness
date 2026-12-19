import type { CapabilityState, CapabilityPin, SkillSummary, SkillDiagnostic } from '@workspace/shared/capabilities'
import type { CapabilityRole, TrustedSkills } from './trusted-skills.ts'

export type SkillRead = ReturnType<TrustedSkills['read']>
export interface SkillCatalog {
  skills: SkillSummary[]
  complete: boolean
  diagnostics: SkillDiagnostic[]
}
export interface SkillProvider {
  isWithdrawn?: (pin: CapabilityPin) => boolean
  observe?: (signal?: AbortSignal) => Promise<SkillCatalog>
  summaries: (role: CapabilityRole) => SkillSummary[]
  read: (role: CapabilityRole, name: string, file?: string, invocation?: 'model' | 'user', signal?: AbortSignal) => SkillRead | Promise<SkillRead>
}

/** Retain exactly the source and bytes actually loaded, independently of later catalog observations. */
export const recordSkillRead = (state: CapabilityState, result: SkillRead): CapabilityState => {
  const current = structuredClone(state)
  const { name, version, hash, source } = result.summary
  const used = current.usedSkills.find((pin) => pin.name === name && pin.hash === hash && JSON.stringify(pin.source) === JSON.stringify(source))
  if (used) used.files = [...new Set([...used.files, result.file])]
  else current.usedSkills.push({ name, version, hash, ...(source ? { source, contentHash: hash } : {}), files: [result.file] })
  return current
}
