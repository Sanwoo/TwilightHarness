import type { PiView, TaskState } from '@workspace/shared'
import { PiViewSchema } from '@workspace/shared/tasks'
import { parseDto } from '@workspace/shared/common'
import type { ProfileResources } from '../../app/profile-resources.ts'
import { piMetrics } from '../agent/pi-observability.ts'

/** Project the selected task's committed agent state without expanding transcript bodies. */
export const projectPiView = (tasks: TaskState[], readArtifact: ProfileResources['readArtifact']): PiView =>
  parseDto(
    PiViewSchema,
    tasks.flatMap((task): PiView => {
      const agent = task.agent
      if (!agent) return []
      return [
        {
          taskId: task.taskId,
          mode: agent.mode,
          status: agent.status,
          draft: agent.draft ? readArtifact(task.projectId, agent.draft) : null,
          notice: agent.notice,
          requests: (task.reservations ?? []).filter((request) => request.dispatchedAt !== undefined).length,
          toolCount: task.tools.length,
          completedTools: task.tools.filter((tool): boolean => !!tool.result && !tool.recovery).length,
          metrics: piMetrics(task),
        },
      ]
    }),
  )
