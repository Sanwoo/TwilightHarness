import { cp } from 'node:fs/promises'
import { trustedSkillManifest } from '../src/skills/skill-manifest.ts'
import { createTrustedSkills } from '../src/skills/trusted-skills.ts'

// Verify reviewed hashes before shipping the exact runtime resources with the desktop app.
createTrustedSkills(undefined, [...trustedSkillManifest]).summaries('main')
for (const skill of trustedSkillManifest) await cp(`src/trusted-skills/${skill.name}`, `dist/trusted-skills/${skill.name}`, { recursive: true, force: true })
