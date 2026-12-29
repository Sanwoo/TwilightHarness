import type { ReactElement } from 'react'
import { useState } from 'react'
import { SidebarTrigger } from '@workspace/ui/components/sidebar'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { SchedulesContent } from './schedules-dialog.tsx'
import { useLocalView } from '../app/local-state.ts'
import { useWorkbench } from '../workbench/workbench-state.ts'

/** Top-level schedule management page with project selection, active/paused sections, triggers and inbox. */
export const ScheduledPage = (): ReactElement => {
  const local = useLocalView((state) => state.snapshot)
  const workbenchProjectId = useWorkbench((state) => state.projectId)
  const [chosenProjectId, setChosenProjectId] = useState('')
  const projects = local?.projects ?? []
  const projectId =
    (projects.some((project) => project.id === chosenProjectId) ? chosenProjectId : undefined) ??
    (projects.some((project) => project.id === workbenchProjectId) ? workbenchProjectId : undefined) ??
    projects[0]?.id
  return (
    <div className="scheduled-page">
      <header className="workspace-toolbar">
        <SidebarTrigger />
        <h1 className="text-sm font-medium">定时任务</h1>
      </header>
      <div className="scheduled-content">
        {local ? (
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex min-w-0 flex-col gap-1">
              <h2 className="text-xl font-medium">日程管理台</h2>
              <p className="text-muted-foreground text-sm">管理活跃与已暂停日程、MCP 事件触发器和运行收件箱。</p>
            </div>
            <div className="w-64 max-w-full">
              <SelectControl
                id="scheduled-project"
                ariaLabel="项目"
                triggerClassName="w-full"
                value={projectId ?? ''}
                placeholder="请选择项目"
                disabled={!projects.length}
                onValueChange={setChosenProjectId}
                options={projects.map((project) => ({ value: project.id, label: project.name }))}
              />
            </div>
          </div>
        ) : null}
        {!local ? (
          <p role="status" className="text-muted-foreground text-sm">
            正在读取项目…
          </p>
        ) : !projectId ? (
          <p className="text-muted-foreground text-sm">请先打开项目，再管理定时日程。</p>
        ) : (
          <SchedulesContent
            key={JSON.stringify([local.scopeId, local.generation, projectId])}
            scope={{ scopeId: local.scopeId, generation: local.generation }}
            projectId={projectId}
            pageMode
            close={() => {}}
          />
        )}
      </div>
    </div>
  )
}
