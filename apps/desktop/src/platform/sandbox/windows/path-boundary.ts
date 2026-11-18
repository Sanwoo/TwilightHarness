import { containsPath } from '../../../storage/path-containment.ts'
// Adapted from DeepSeek Harness f3803c96974ad4a94195fb97e5c637e9c2a3afe3 (MIT); see LICENSE.
import { realpathSync } from 'node:fs'
const containsDirectory = (root: string, candidate: string): boolean => {
  return containsPath(realpathSync.native(root), realpathSync.native(candidate))
}
export const assertTempRootOutsideWorkspace = (workspaceRoot: string, tempRoot: string): void => {
  if (containsDirectory(workspaceRoot, tempRoot)) {
    throw new Error(`Windows ACL temp root must be outside the workspace: workspace=${workspaceRoot}; temp=${tempRoot}`)
  }
}
export const assertPrivateTempDisjoint = (writableDirs: readonly string[], tempDir: string): void => {
  for (const writableDir of writableDirs) {
    if (containsDirectory(writableDir, tempDir) || containsDirectory(tempDir, writableDir)) {
      throw new Error(`AclSandbox private temp directory must be disjoint from writable directories: writable=${writableDir}; temp=${tempDir}`)
    }
  }
}
