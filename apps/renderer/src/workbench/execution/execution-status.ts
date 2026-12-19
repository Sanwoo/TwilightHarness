/** Shared tool status labels and cancellation helpers. */
import type { TaskTools } from '@workspace/shared/resources'
import { isCancelledToolError } from './task-presentation.ts'

/** Display tool names in Chinese while preserving unknown tool identifiers. */
export const toolLabels: Record<string, string> = {
  search_text: '搜索资料',
  web_search: '搜索网页',
  web_fetch: '抓取网页',
  read_text: '读取文本',
  submit_text_draft: '保存回复',
  ask_user_question: '请求你的回答',
  review: '请求正文评审',
  todo_write: '更新执行清单',
  delegate_batch: '分派子任务',
  browser: '操作浏览器',
  read_skill: '加载技能',
  discover_tools: '查找工具',
  enable_tools: '启用工具',
  bash: 'Bash 命令',
  pwsh: 'PowerShell 命令',
  run_code: '运行 Node 程序',
  workflow: '执行 Workflow',
}

/** Display labels for stored tool execution statuses. */
export const toolStates: Record<TaskTools[number]['status'], string> = {
  pending: '结果未知',
  preparing: '准备中',
  running: '执行中',
  completed: '成功',
  error: '失败',
  unknown: '结果未知',
  not_started: '未开始',
}

/** True when a stored tool record ended in one of the cancelled error codes. */
export const toolCancelled = (tool: TaskTools[number]): boolean => isCancelledToolError(tool.structured?.error?.code)
