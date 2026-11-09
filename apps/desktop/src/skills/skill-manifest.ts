import type { TrustedSkill } from './trusted-skills.ts'

export const trustedSkillManifest: readonly TrustedSkill[] = [
  {
    name: 'office-export-pdf',
    description: "Export DOC/DOCX, XLS/XLSX, or PPT/PPTX to a verified PDF, with visual inspection only when requested or appearance is the task's focus.",
    version: '1.0.0',
    hash: '2f3b4b48b3d269ffb5f08d3157e0442c4b2b8959924e16ecd734090d1aa6f4c6',
    available: true,
    reason: '',
    roles: ['main', 'agent'],
    enabled: true,
    files: {
      'SKILL.md': '707a1b9fc29c5964f7bfa3ad300aa06cf1482badc58a4bf674835c04df16df2e',
      'references/convert.md': 'd5ee5bf08e0df32054b79b7696499a390aafe2c3dcaa2d33a6bae68af60c983d',
      'references/render.md': '900a049fc0c6066ac230f5202a84a88ad29daad99d7af1cacc0e39339ea405fb',
    },
  },
  {
    name: 'office-pptx',
    description: 'Create, edit, and verify editable PowerPoint (.pptx) slides, including requested layout and visual checks.',
    version: '1.0.0',
    hash: '6aa2666d2f896b040c849586deeaf47cc2e20d9ba62a18452b5f61c806697754',
    available: true,
    reason: '',
    roles: ['main', 'agent'],
    enabled: true,
    files: {
      'SKILL.md': '5bc1f55f9788ee7a949fe3a7077040f719df8880b0d694e009112b1a1a349990',
      'references/create.md': 'b03d8182720df32598ecf02f7b6225ed0b0d8be9bbc59290c3f68b3544d40001',
      'references/verify.md': 'aaaf8c2da0298f954981863cd8746b25611fa8d49e1d0ce5ca49a4e4cc0bd423',
      'references/render.md': '13b30af8600c86bcfd30d5ce2f2ae38d286b52b568b241eea57b4ec3e483d4fd',
    },
  },
  {
    name: 'office-xlsx',
    description: 'Create, edit, and verify Excel (.xlsx) workbooks with preserved sheets, types, formatting, formulas, and requested calculated results.',
    version: '1.0.0',
    hash: '6708ae09582033ccbbbabb7b11b20f3094259083c44b5996d9e80aa72a1f8db1',
    available: true,
    reason: '',
    roles: ['main', 'agent'],
    enabled: true,
    files: {
      'SKILL.md': 'e2c26d7df7e4a8894420e44bd4674caae80618489f6624d70d7588bfee63fa94',
      'references/recalculate.md': '1994144120f17566a3bbd1e4ed8b953d4ccea937a587be7c762072704718d00f',
      'references/render.md': 'be4672bf8334ac11996b418c2ef78e5b88c0a71dce434f60aae95cce63f46fb2',
    },
  },
  {
    name: 'tool-usage',
    description: 'Read authorized project inputs with registered tools and report verifiable results.',
    version: '1.0.0',
    hash: 'fae26461dd9de7b77e3001523948c4954c9d11a5a611d204442e46d975df864d',
    available: true,
    reason: '',
    roles: ['main', 'agent', 'browser'],
    enabled: true,
    files: {
      'SKILL.md': 'ac55c9d8b422e9667894ef16944b9ce68ef63c6b321a53dc3304d564af471965',
    },
  },
]
