import { canonicalJson } from '@workspace/shared/common'
import { isCompactCommand, parsePlanCommand, type TaskBridge, type TaskCommand, type TaskInput, type TaskReceipt } from '@workspace/shared/tasks'

/** Create identities only for a new explicit intent; uncertain retries keep the complete original command. */
export const createTaskCommand = (input: Omit<TaskCommand, 'command_id' | 'expires_at'>): TaskCommand => ({
  ...input,
  command_id: crypto.randomUUID(),
  expires_at: Date.now() + 60000,
})

const rejectionMessages: Record<string, string> = {
  plan_off_attachments: '/plan off 不能携带附件，请先移除附件',
  model_maintenance_busy: '模型维护中，请稍后重试',
  compact_busy: '会话仍在执行或已有排队输入，请在空闲时压缩',
  compact_attachments: '/compact 不能携带附件',
}

/** Derive acknowledgement from the saved action, so a prior receipt never clears changed input. */
export const submissionFeedback = (action: TaskCommand['action'], receipt: TaskReceipt): { acknowledgeInput: boolean; error: boolean; message: string } => {
  if (receipt.result.status === 'rejected') {
    const reason = rejectionMessages[receipt.result.reason ?? ''] ?? receipt.result.reason ?? '版本或执行条件已改变'
    return { acknowledgeInput: false, error: true, message: `请求被拒绝：${reason}。输入已保留。` }
  }
  if (canonicalJson(receipt.command.action) !== canonicalJson(action)) return { acknowledgeInput: false, error: false, message: '已确认原提交；本次修改未提交，输入已保留。' }
  const accepted = (message: string): ReturnType<typeof submissionFeedback> => ({ acknowledgeInput: true, error: false, message })
  if (action.kind === 'submit_turn' && isCompactCommand(action.text)) return accepted('上下文维护已受理，状态以日志为准。')
  if (action.kind === 'set_plan_mode' || (action.kind === 'submit_turn' && parsePlanCommand(action.text))) return accepted('模式选择已保存；运行中从下一步生效。')
  if (action.kind === 'stop') return accepted('已受理停止请求，执行状态以日志为准。')
  if (action.kind === 'submit_turn') return accepted('输入已接收并保存，等待模型使用。')
  return accepted('请求已保存')
}

/**
 * IPC 失败不代表 main 未保存：同一作用域、任务和动作重试时保留原始完整命令，供 main 去重。
 * 收到回执或用户换成另一动作才开启新提交；不能在通信或进程异常后重新生成 command_id。
 * 回执对应的输入是否仍可清空，由 submissionFeedback 比较原动作与当前动作决定。
 */
export const createTaskSubmission = (submit: TaskBridge['sendTaskCommand']): TaskBridge['sendTaskCommand'] => {
  let pending: { key: string; input: TaskInput<'sendTaskCommand'> } | undefined
  return async (input): Promise<TaskReceipt> => {
    const { command } = input
    const key = canonicalJson([input.scopeId, input.generation, command.task_id, command.action])
    if (pending?.key !== key) pending = { key, input: structuredClone(input) }
    const attempt = pending
    const receipt = await submit(attempt.input)
    if (pending === attempt) pending = undefined
    return receipt
  }
}
