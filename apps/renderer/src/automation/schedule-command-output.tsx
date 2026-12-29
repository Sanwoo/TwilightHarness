import type { ScheduleHistoryCommand } from '@workspace/shared/schedules'
import type { ReactElement } from 'react'

/** Safe plain-text execution output shared by schedule history and event trigger cards. */
export const ScheduleCommandOutput = ({ executionKind, command }: { executionKind: 'command' | 'script'; command: ScheduleHistoryCommand }): ReactElement => (
  <div className="bg-muted/30 grid gap-1 rounded-md border p-2 text-xs">
    <p>
      <span className="font-medium">{executionKind === 'script' ? '脚本' : '命令'}</span> ·{' '}
      {command.exitCode !== null ? `退出码：${command.exitCode}${command.timedOut ? ' · 已超时' : ''}` : command.timedOut ? '已超时 · 无退出码' : '无退出码'}
      {` · 耗时 ${command.durationMs} ms`}
      {command.truncated ? ' · 输出已截断' : ''}
    </p>
    <pre data-command-output className="max-h-48 overflow-auto font-mono text-xs break-words whitespace-pre-wrap">
      {command.output || '（无输出）'}
    </pre>
  </div>
)
