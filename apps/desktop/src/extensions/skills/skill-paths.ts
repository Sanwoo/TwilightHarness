import type { SkillRoot } from '@workspace/shared/capabilities'
import { isAbsolute } from 'node:path'
import { canonicalWorkspacePath } from '../../resources/workspace/workspace-fs.ts'

/** Canonicalize skill root paths once before confirmation and reuse the same value for storage. */
export const normalizeSkillRoots = (roots: readonly SkillRoot[]): SkillRoot[] =>
  roots.map((root): SkillRoot => {
    if (!isAbsolute(root.path) || root.path.includes('\0') || (root.scope === 'workspace') !== !!root.projectId) throw new Error('请选择绝对路径及有效工作区')
    return { ...root, path: canonicalWorkspacePath(root.path, root.path).path }
  })
