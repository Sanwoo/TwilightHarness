import type { TaskInput, TaskReceipt } from '@workspace/contracts'

type Command = TaskInput<'sendTaskCommand'>
interface ChildReceiptResult {
  notice: string
  appliedText?: string
}

/** Reconcile immediate and observed receipts identically, clearing input only after an applied acknowledgement. */
export const confirmChildReceipt = async (input: Command, receipt: TaskReceipt, current: () => boolean): Promise<ChildReceiptResult | null> => {
  if (!current() || receipt.command.command_id !== input.command.command_id) return null
  await window.harness!.confirmTaskSubmission({ scopeId: input.scopeId, generation: input.generation, commandId: receipt.command.command_id, rejected: receipt.result.status === 'rejected' })
  if (!current()) return null
  return {
    notice: receipt.result.status === 'rejected' ? `续接被拒绝：${receipt.result.reason ?? '执行条件变化'}。输入已保留。` : '续接已确认，将在此电脑执行。',
    ...(receipt.result.status === 'applied' && input.command.action.kind === 'continue_child' ? { appliedText: input.command.action.text } : {}),
  }
}
