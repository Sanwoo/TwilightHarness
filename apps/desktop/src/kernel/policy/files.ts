/**
 * Module: kernel/policy/files
 * Responsibility: confirmations for directory grants, external links and opening source files.
 * Boundary: pure functions; target paths/URLs are supplied by main.
 */
import { escapedText, existingFileAccessLines, pathLabel, type FileAccessReenableContext, type ProjectPermissions, type TrustedConfirmationRequest } from './shared.ts'

/** Confirmation for permanently deleting a project and all of its profile-owned local data. */
export const projectRemovalConfirmation = (input: {
  project: { id: string; name: string }
  folderPath?: string | undefined
  sessionCount: number
  scheduleTaskCount: number
  eventTriggerCount: number
}): TrustedConfirmationRequest => ({
  kind: 'project-removal',
  title: '永久删除项目',
  message: `永久删除项目「${escapedText(input.project.name)}」及其全部本机数据？`,
  detail: [
    `项目：${escapedText(input.project.name)}`,
    ...(input.folderPath ? [`文件夹：${pathLabel(input.folderPath)}（保留）`] : []),
    `将删除 ${input.sessionCount} 个会话、${input.scheduleTaskCount} 个定时日程、${input.eventTriggerCount} 个事件触发器。`,
    '同时删除任务输入、Job/Workflow 历史、运行记录、项目文件引用与偏好。',
    '不可恢复；磁盘上的文件夹不受影响。',
  ].join('\n'),
  confirmLabel: '永久删除项目',
  cancelLabel: '取消',
})

/** Confirmation for opening a folder as a project and granting initial file access. */
export const projectFolderGrantConfirmation = (name: string, path: string): TrustedConfirmationRequest => ({
  kind: 'directory-grant',
  title: '打开并授权文件夹',
  message: `将文件夹「${escapedText(name)}」作为项目打开并授权读取？`,
  detail: [`文件夹：${pathLabel(path)}`, '将创建项目并启用文件访问；编辑或创建文件仍需按任务授权。', '可在项目设置中撤销授权。'].join('\n'),
  confirmLabel: '打开并授权',
  cancelLabel: '取消',
})

/** Confirmation for granting or expanding access to a project directory, or re-enabling file access for an existing project. */
export const directoryGrantConfirmation = (
  project: { id: string; name: string },
  previous: ProjectPermissions,
  path: string,
  existing?: FileAccessReenableContext,
  mode: 'grant' | 'reenable' = 'grant',
): TrustedConfirmationRequest => {
  const reenable = mode === 'reenable'
  return {
    kind: 'directory-grant',
    title: reenable ? '重新启用文件访问' : '授权项目目录',
    message: reenable ? `为项目「${escapedText(project.name)}」重新启用文件访问？` : `为项目「${escapedText(project.name)}」授权访问所选目录？`,
    detail: [
      `项目：${escapedText(project.name)}`,
      `目录：${pathLabel(path)}`,
      `文件访问：${previous.fileAccess ? '保持启用' : '启用'}`,
      ...(previous.fileAccess ? [] : existingFileAccessLines(existing)),
      reenable ? '恢复已有目录与文件读取；编辑或创建文件仍需按任务授权。' : '新增目录授权；编辑或创建文件仍需按任务授权。',
      '可在项目设置中撤销授权。',
    ].join('\n'),
    confirmLabel: reenable ? '重新启用文件访问' : '确认授权目录',
    cancelLabel: '取消',
  }
}

/** Confirmation for opening an external URL from main. */
export const externalLinkConfirmation = (url: string): TrustedConfirmationRequest => ({
  kind: 'external-link',
  title: '打开外部链接',
  message: '在系统默认浏览器中打开此链接？',
  detail: `${escapedText(url)}\n将在默认浏览器打开，并离开 Twilight Harness。`,
  confirmLabel: '打开链接',
  cancelLabel: '取消',
})

/** Confirmation for opening a project source file in a system application. */
export const openSourceFileConfirmation = (path: string, version: string): TrustedConfirmationRequest => ({
  kind: 'open-source-file',
  title: '用系统应用打开本地文件',
  message: '用系统默认应用打开此文件？',
  detail: [`文件：${pathLabel(path)}`, `版本：${escapedText(version)}`, '将用系统默认应用打开；文件变动会拒绝，系统应用可能执行其中内容。'].join('\n'),
  confirmLabel: '用系统应用打开',
  cancelLabel: '取消',
})

/** Confirmation for removing a worktree, with a stronger second confirmation when local work would be discarded. */
export const worktreeRemovalConfirmation = (input: { path: string; branch: string; reason?: string; mode?: 'remove' | 'force' }): TrustedConfirmationRequest => {
  const force = input.mode === 'force'
  return {
    kind: 'worktree-removal',
    title: force ? '强制移除 Worktree' : '移除 Worktree',
    message: force ? `强制移除 Worktree 并删除分支「${escapedText(input.branch)}」？` : `移除 Worktree 并删除分支「${escapedText(input.branch)}」？`,
    detail: [
      `工作区：${pathLabel(input.path)}`,
      `分支：${escapedText(input.branch)}`,
      ...(input.reason ? [`原因：${escapedText(input.reason)}`] : []),
      force ? '将强制删除工作区与未合并分支，未提交文件会丢失且不可恢复。' : '仅在工作区干净且分支已合并时移除；否则会保留现场。',
    ].join('\n'),
    confirmLabel: force ? '强制移除' : '移除 Worktree',
    cancelLabel: '取消',
  }
}
