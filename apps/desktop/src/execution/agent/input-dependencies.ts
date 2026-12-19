import { type TaskState, type InputDependencies, emptyDependencies, mergeDependencies } from '@workspace/shared/tasks'
import type { LocalProject } from '@workspace/shared/shell'

/** Snapshot main-owned scheduler inputs and capability pins; model output cannot remove these dependencies. */
export const captureInputs = (task: TaskState, project: LocalProject | undefined, ids: string[], tool?: string): InputDependencies => {
  const files = project?.id === task.projectId ? project.files : []
  const capabilities = task.agent?.capabilities
  const actual: InputDependencies = {
    ...emptyDependencies(),
    files: ids.map((id) => {
      const file = files.find((row): boolean => row.id === id && row.readable)
      if (!file) throw new Error('Input authorization changed')
      return { fileId: id, version: file.version, hash: file.hash }
    }),
    skills: (capabilities?.usedSkills ?? []).filter((skill) => !skill.source).map(({ name, version, hash }) => ({ name, version, hash })),
    tools: (capabilities?.tools ?? []).filter((row): boolean => row.name === tool || !!capabilities?.usedTools.includes(row.name)).map(({ name, version, hash }) => ({ name, version, hash })),
  }
  return mergeDependencies(task.agent?.inputs ?? emptyDependencies(), actual)
}
