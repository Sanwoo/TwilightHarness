import { join, resolve } from 'node:path'
import { readBounded } from '../../storage/local-files.ts'
import { canonicalWorkspacePath, probeWorkspaceFile } from '../../resources/workspace/workspace-fs.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'
import type { WorktreeBinding } from '@workspace/shared/sessions'

/** A recorded cwd must still be the same linked checkout; never fall through to an enclosing repository. */
export const verifyWorktreeIdentity = (record: WorktreeBinding): void => {
  if (!probeWorkspaceFile(record.path)?.isDirectory() || canonicalWorkspacePath(record.path, '.').path !== record.path)
    throw new LocalOperationError('Worktree 检出缺失或目录已改变。请显式恢复或切换回原目录。')
  const text = (directory: string, file: string): string => readBounded(directory, file, 32768).toString('utf8').trimEnd()
  const pointer = text(record.path, '.git')
  if (
    !pointer.startsWith('gitdir: ') ||
    resolve(record.path, pointer.slice(8)) !== record.gitDirectory ||
    canonicalWorkspacePath(record.gitDirectory, '.').path !== record.gitDirectory ||
    resolve(record.gitDirectory, text(record.gitDirectory, 'commondir')) !== record.gitCommonDir ||
    canonicalWorkspacePath(record.gitCommonDir, '.').path !== record.gitCommonDir ||
    text(record.gitDirectory, 'HEAD') !== `ref: refs/heads/${record.branch}` ||
    resolve(record.gitDirectory, text(record.gitDirectory, 'gitdir')) !== join(record.path, '.git')
  )
    throw new LocalOperationError('Worktree Git 身份或分支已改变，未绑定该目录。')
}
