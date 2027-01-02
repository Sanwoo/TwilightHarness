/**
 * Module: automation/schedules/schedule-errors
 * Responsibility: typed schedule domain errors shared by schedule IPC/host and the loopback HTTP API.
 * Boundary: preserves existing public message text while exposing a stable code for HTTP classification.
 */
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'

/** Target project/session is missing, archived, unavailable or not executable; keep the existing public message. */
export class ScheduleTargetUnavailableError extends LocalOperationError {
  readonly scheduleErrorCode = 'schedule_unavailable' as const
  constructor(message: string) {
    super(message)
    this.name = 'ScheduleTargetUnavailableError'
  }
}
