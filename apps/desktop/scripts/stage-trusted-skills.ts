import { cp } from 'node:fs/promises'
import { trustedSkillManifest } from '../src/extensions/skills/trusted-skill-manifest.ts'
import { createTrustedSkills } from '../src/extensions/skills/trusted-skills.ts'

// Verify reviewed hashes before shipping the exact runtime resources with the desktop app.
createTrustedSkills(undefined, [...trustedSkillManifest]).summaries('main')
for (const skill of trustedSkillManifest) await cp(`bundled/trusted-skills/${skill.name}`, `dist/trusted-skills/${skill.name}`, { recursive: true, force: true })
