import type { TaskViewRow, AgentRole } from '@workspace/shared'
import { taskTerminal } from '@workspace/shared/tasks'

export const roleLabels: Record<AgentRole, string> = { agent: '子会话', browser: '浏览器操作' }
type TaskPhase = TaskViewRow['task']['phase']
type TaskDisplayState = TaskPhase | 'waiting_device' | 'stopping' | 'waiting_human' | 'waiting_children'
const phases: Record<TaskPhase, string> = { ready: '准备就绪', running: '执行中', paused: '已暂停', waiting: '等待回答', completed: '已完成', cancelled: '已停止', requires_review: '需要核验' }
/** Derive display state without changing the task owner or persisted execution phase. */
export const taskDisplayState = (row: TaskViewRow, connected: boolean): TaskDisplayState =>
  !connected
    ? 'waiting_device'
    : row.task.execution?.status === 'stopping'
      ? 'stopping'
      : taskTerminal(row.task.phase)
        ? row.task.phase
        : row.task.agent_status === 'waiting_human'
          ? 'waiting_human'
          : row.task.agent_status === 'waiting_children'
            ? 'waiting_children'
            : row.task.phase

/** Keep liveness separate from execution; loss of heartbeat never implies cloud execution or takeover. */
export const phaseLabel = (row: TaskViewRow, connected: boolean): string => {
  const state = taskDisplayState(row, connected)
  if (state === 'waiting_device') return `本机状态未确认（最后：${phases[row.task.phase]}）`
  if (state === 'waiting_human') return '等待执行电脑人工处理'
  if (state === 'waiting_children') return '等待子任务'
  if (state === 'stopping') return '正在收敛'
  return phases[state]
}
