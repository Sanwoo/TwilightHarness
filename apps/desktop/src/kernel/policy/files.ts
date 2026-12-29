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
  message: `允许永久删除项目「${escapedText(input.project.name)}」及其全部本机数据吗？`,
  detail: [
    `项目：${escapedText(input.project.name)}（${escapedText(input.project.id)}）`,
    ...(input.folderPath ? [`文件夹（展示路径，不会删除）：${escapedText(input.folderPath)}`] : []),
    `将删除 ${escapedText(String(input.sessionCount))} 个会话、${escapedText(String(input.scheduleTaskCount))} 个定时日程、${escapedText(String(input.eventTriggerCount))} 个事件触发器。`,
    '',
    '此操作不可逆，将永久删除该项目在本机 Profile 中的全部数据：',
    '- 所有会话（含已归档会话、子 Agent 会话与待恢复 tombstone）、任务与排队输入；',
    '- 所有后台 Job、Workflow 及其运行历史；',
    '- 所有定时日程（session/new-session/固定命令/受监督脚本）与 MCP 事件触发器、运行历史；',
    '- 本地不可变 artifacts、导入文件快照、草稿、偏好与目录授权引用。',
    '',
    `请核对项目名称：${escapedText(input.project.name)}。删除后无法恢复；只能通过删除前的本地备份恢复。`,
    '项目目录磁盘上的文件不受影响：不会删除或修改磁盘上的项目文件夹。',
    '本确认由 main 原生窗口展示；Renderer 不能代替真人确认。',
  ].join('\n'),
  confirmLabel: '永久删除项目',
  cancelLabel: '取消',
})

/** Confirmation for creating a project anchored to the selected folder. */
export const projectFolderGrantConfirmation = (name: string, path: string): TrustedConfirmationRequest => ({
  kind: 'directory-grant',
  title: '创建项目并授权文件夹',
  message: `允许创建项目「${escapedText(name)}」并授权访问所选文件夹吗？`,
  detail: [
    `项目：${escapedText(name)}`,
    `文件夹：${escapedText(path)}`,
    '确认后将创建项目并启用文件访问；代理工具可读取该目录，并按任务授权编辑或创建文件。',
    '目录授权属于本机文件访问权限；Renderer 不能代替真人确认。',
  ].join('\n'),
  confirmLabel: '创建并授权',
  cancelLabel: '取消',
})

/** Confirmation for granting or expanding access to a project directory. */
export const directoryGrantConfirmation = (project: { id: string; name: string }, previous: ProjectPermissions, path: string, existing?: FileAccessReenableContext): TrustedConfirmationRequest => ({
  kind: 'directory-grant',
  title: '授权项目目录',
  message: `允许项目「${escapedText(project.name)}」访问所选目录吗？`,
  detail: [
    `项目：${escapedText(project.name)}（${escapedText(project.id)}）`,
    `目录：${escapedText(path)}`,
    ...(previous.fileAccess ? ['文件访问：保持启用'] : ['文件访问：false → true（将新启用：文件访问）', ...existingFileAccessLines(existing)]),
    '',
    '确认后，此项目会新增一条本机目录授权；代理工具可读取该目录及后续导入的文件快照，授权关闭或撤销后不可再读取。',
    '目录授权属于本机文件访问权限；Renderer 不能代替真人确认。',
  ].join('\n'),
  confirmLabel: '确认授权目录',
  cancelLabel: '取消',
})

/** Confirmation for opening an external URL from main. */
export const externalLinkConfirmation = (url: string): TrustedConfirmationRequest => ({
  kind: 'external-link',
  title: '打开外部链接',
  message: '允许在系统默认浏览器中打开此链接吗？',
  detail: `${escapedText(url)}\n\n外部链接会离开 Twilight Harness 并交由系统浏览器处理；请确认域名与参数是你预期的真实操作。`,
  confirmLabel: '打开链接',
  cancelLabel: '取消',
})

/** Confirmation for opening a project source file in a system application. */
export const openSourceFileConfirmation = (path: string, version: string): TrustedConfirmationRequest => ({
  kind: 'open-source-file',
  title: '用系统应用打开本地文件',
  message: '允许将此本地文件交给系统默认应用打开吗？',
  detail: [
    `完整路径：${escapedText(path)}`,
    `文件版本：${escapedText(version)}`,
    '',
    '系统默认应用可能执行脚本（如 .command / .bat / .cmd）或渲染活动内容（如 .html）；本次确认绑定上述路径与该文件版本，确认期间文件被修改或替换时会拒绝打开。',
  ].join('\n'),
  confirmLabel: '用系统应用打开',
  cancelLabel: '取消',
})
