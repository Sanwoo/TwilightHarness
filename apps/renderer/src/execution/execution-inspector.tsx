import { AgentTeam } from './agent-team.tsx'
import type { ReactElement } from 'react'
import { planModeLabel, type LocalScopeInput, type TaskView } from '@workspace/contracts'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@workspace/ui/components/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@workspace/ui/components/tabs'
import { CapabilityPanel } from './capability-panel.tsx'
import { elapsedLabel } from './task-presentation.ts'
import { useWorkbench } from '../app/workbench-state.ts'

/** Keep execution facts  in a separate inspector boundary. */
export const ExecutionInspector = ({
  row,
  scope,
  open,
  onOpenChange,
}: {
  row: TaskView['tasks'][number]
  scope: LocalScopeInput

  open: boolean
  onOpenChange: (open: boolean) => void
}): ReactElement => {
  const task = row.task
  const localSkills = useWorkbench((state) => state.snapshot?.control?.localSkills)
  const pi = useWorkbench((state) => (state.details?.taskId === task.task_id ? state.details.pi.find((item): boolean => item.taskId === task.task_id) : undefined))
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className="execution-inspector sm:max-w-lg"
        onCloseAutoFocus={(event): void => {
          event.preventDefault()
          document.getElementById('execution-details-trigger')?.focus()
        }}
      >
        <SheetHeader>
          <SheetTitle>执行详情</SheetTitle>
          <SheetDescription>查看实际用量、执行设备、技能与工具。</SheetDescription>
        </SheetHeader>
        <Tabs defaultValue="overview" className="inspector-tabs">
          <TabsList>
            <TabsTrigger value="overview">概览</TabsTrigger>
            <TabsTrigger value="capabilities">技能与工具</TabsTrigger>
            <TabsTrigger value="team">团队与任务板</TabsTrigger>
          </TabsList>
          <TabsContent value="overview">
            <dl className="task-facts">
              <dt>会话模式</dt>
              <dd>{planModeLabel(task.conversation?.plan)}</dd>
              <dt>任务</dt>
              <dd>{task.task_id.slice(0, 8)}</dd>
              <dt>执行设备</dt>
              <dd>此电脑 · {task.owner_device_id.slice(0, 8)}</dd>
              <dt>版本 / 修订</dt>
              <dd>
                v{task.task_version} / r{task.revision}
              </dd>
              <dt>工作区基础版本</dt>
              <dd>
                v{task.project_version} → 当前 v{row.current_project_version}
              </dd>
              <dt>请求</dt>
              <dd>{pi?.requests ?? '原设备保留'}</dd>
            </dl>
            {pi?.metrics ? (
              <section className="execution-metrics" aria-label="本机运行用量">
                <p>
                  累计执行 {elapsedLabel(pi.metrics.elapsedMs)} · 错误 {pi.metrics.errors} · 用量未知请求 {pi.metrics.unknownRequests}
                </p>
                <p>
                  {pi.metrics.usageKind === 'fake-placeholder' ? 'Fake 占位用量（不代表模型消耗）' : '供应商报告用量'}：输入 {pi.metrics.usage.input} / 输出 {pi.metrics.usage.output} / 缓存读{' '}
                  {pi.metrics.usage.cacheRead} / 缓存写 {pi.metrics.usage.cacheWrite}
                </p>
                {pi.metrics.runs.map((run): ReactElement => (
                  <p key={run.runId}>
                    Run {run.runId.slice(0, 8)} · {run.parentId ? '子任务' : '主任务'} · attempt {run.attempt} · {run.status}
                  </p>
                ))}
              </section>
            ) : null}
            <p className="execution-note">目录授权、模型许可、人工接管须在执行电脑核验。</p>
          </TabsContent>
          <TabsContent value="team">
            <AgentTeam
              key={`${scope.scopeId}/${scope.generation}/${task.conversation?.id ?? task.task_id}`}
              {...scope}
              projectId={task.project_id}
              conversationId={task.conversation?.id ?? task.task_id}
            />
          </TabsContent>
          <TabsContent value="capabilities">
            <CapabilityPanel usage={task.capabilities ?? []} localSkills={localSkills} />
          </TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  )
}
