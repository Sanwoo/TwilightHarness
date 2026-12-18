import type { ScheduleRecord, ScheduleTiming } from '@workspace/shared'
import { resolveScheduleTiming, type ScheduleTimingIntent } from '@workspace/shared/schedules'
import { ipcErrorMessage } from '../app/ipc-error.ts'

export const kinds = { after: '延时一次', at: '指定时间', every: '固定间隔', daily: '每天', weekly: '每周', cron: 'Cron' }
export const timeText = (value: string, timeZone?: string): string =>
  new Date(value).toLocaleString(undefined, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short', timeZone })
export const errorText = (error: unknown): string => ipcErrorMessage(error, '保存未确认，请刷新后重试。')
export const statuses: Record<string, string> = {
  waiting: '等待执行',
  claimed: '已领取',
  processing: '执行中',
  consumed: '已被请求使用',
  completed: '执行已完成',
  failed: '执行失败 / 需核验',
  stopped: '执行已停止',
  withdrawn: '已撤回',
}

export interface ScheduleDraft {
  sessionId: string
  title: string
  prompt: string
  kind: ScheduleRecord['kind']
  seconds: number
  zone: string
  time: string
  at: string
  weekdays: number[]
  expression: string
}

export const scheduleTiming = ({ kind, seconds, zone, time, at, weekdays, expression }: ScheduleDraft): ScheduleTiming => {
  const localTime = time.length === 5 ? `${time}:00` : time
  const localAt = at.split('T')
  switch (kind) {
    case 'after':
      return { kind, after_seconds: seconds }
    case 'at':
      return { kind, at: { date: localAt[0]!, time: localAt[1]?.length === 5 ? `${localAt[1]}:00` : (localAt[1] ?? ''), time_zone: zone } }
    case 'every':
      return { kind, every_seconds: seconds }
    case 'daily':
      return { kind, daily: { time: localTime, time_zone: zone } }
    case 'weekly':
      return { kind, weekly: { time: localTime, time_zone: zone, weekdays } }
    case 'cron':
      return { kind, cron: { expression, time_zone: zone } }
  }
}

export const previewOccurrence = (intent: ScheduleTimingIntent, now: number): { at?: string; relative?: string; retained?: boolean; error?: string } => {
  try {
    const { timing, retained } = resolveScheduleTiming(intent, now)
    if (retained) return { at: timing.scheduledAt, retained }
    if (timing.kind === 'after') return { relative: `保存后 ${timing.afterSeconds} 秒执行。` }
    if (timing.kind === 'every') return { relative: `首次执行：保存后 ${timing.everySeconds} 秒；之后每 ${timing.everySeconds} 秒执行。` }
    return { at: timing.scheduledAt }
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : '请补全有效的时间规则。' }
  }
}
