/**
 * Module: kernel/policy/files
 * Responsibility: confirmations for directory grants, external links and opening source files.
 * Boundary: pure functions; target paths/URLs are supplied by main.
 */
import { escapedText, existingFileAccessLines, type FileAccessReenableContext, type ProjectPermissions, type TrustedConfirmationRequest } from './shared.ts'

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
    `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
    ...(input.folderPath ? [`文件夹：${escapedText(input.folderPath)}（不会删除）`] : []),
    `将删除 ${escapedText(String(input.sessionCount))} 个会话、${escapedText(String(input.scheduleTaskCount))} 个定时日程、${escapedText(String(input.eventTriggerCount))} 个事件触发器。`,
    '不可恢复（不可逆）：将删除该项目的全部会话（含子 Agent 会话）、任务与排队输入、后台 Job/Workflow、定时日程（含固定命令与受监督脚本）、MCP 事件触发器、运行历史、artifacts、文件快照、草稿、偏好与授权引用。',
    `请核对项目名称：${escapedText(input.project.name)}；删除后只能通过删除前的本地备份恢复。`,
    '项目目录磁盘上的文件不受影响。',
  ].join('\n'),
  confirmLabel: '永久删除项目',
  cancelLabel: '取消',
})

/** Confirmation for opening a folder as a project and granting initial file access. */
export const projectFolderGrantConfirmation = (name: string, path: string): TrustedConfirmationRequest => ({
  kind: 'directory-grant',
  title: '打开并授权文件夹',
  message: `将文件夹「${escapedText(name)}」作为项目打开并授权读取？`,
  detail: [
    `文件夹：${escapedText(path)}`,
    '将创建项目并启用文件访问：代理可读取该文件夹，编辑或创建文件仍需按任务授权。',
    '文件访问保持启用时，同一文件夹再次打开不会重复询问；可在项目设置中撤销授权。',
  ].join('\n'),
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
      `项目：${escapedText(project.name)}（${escapedText(project.id)}）`,
      `目录：${escapedText(path)}`,
      ...(previous.fileAccess ? ['文件访问：保持启用'] : ['文件访问：已关闭 → 将启用', ...existingFileAccessLines(existing)]),
      '',
      reenable
        ? '将恢复读取该文件夹、已有授权目录和文件快照；编辑或创建文件仍需按任务授权。'
        : `将新增一条本机目录授权${previous.fileAccess ? '' : '并启用文件访问'}；可读取该目录及导入的文件快照，编辑或创建文件仍需按任务授权。`,
      '可随时在项目设置中撤销授权。',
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
  detail: `${escapedText(url)}\n链接将离开 Twilight Harness，交由系统默认浏览器打开。`,
  confirmLabel: '打开链接',
  cancelLabel: '取消',
})

/** Confirmation for opening a project source file in a system application. */
export const openSourceFileConfirmation = (path: string, version: string): TrustedConfirmationRequest => ({
  kind: 'open-source-file',
  title: '用系统应用打开本地文件',
  message: '用系统默认应用打开此文件？',
  detail: [`路径：${escapedText(path)}`, `文件版本：${escapedText(version)}`, '', '系统应用可能执行脚本或渲染活动内容；确认期间文件被修改或替换将拒绝打开。'].join('\n'),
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
      `路径：${escapedText(input.path)}`,
      `分支：${escapedText(input.branch)}`,
      ...(input.reason ? [`原因：${escapedText(input.reason)}`] : []),
      force
        ? `不可恢复：Worktree 中的未提交、未跟踪或被忽略文件，以及分支「${escapedText(input.branch)}」上尚未合并的提交将被删除；该分支也会被强制删除。`
        : '仅当任务已结束、Worktree 干净、HEAD 与记录的 baseCommit 一致且分支已合并时自动移除；否则保留现场并另行请求强制移除确认。会话会恢复到原工作目录。',
    ].join('\n'),
    confirmLabel: force ? '强制移除' : '移除 Worktree',
    cancelLabel: '取消',
  }
}
