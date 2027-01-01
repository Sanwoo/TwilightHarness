import type { ReactElement } from 'react'
import { ChevronDown } from 'lucide-react'
import { type TodoItem, todoResult } from '@workspace/shared/tasks'
import { Button } from '@workspace/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@workspace/ui/components/collapsible'
import { Trace, TraceIcon, TraceLine, TraceStatus, TraceTitle, type TraceStatusKind } from '@workspace/ui/components/trace'

const statuses = { pending: '待办', in_progress: '进行中', completed: '已完成' }
const traceStatuses = { pending: 'pending', in_progress: 'running', completed: 'success' } as const satisfies Record<TodoItem['status'], TraceStatusKind>

export const TodoList = ({ todos, label: labelInput }: { todos: TodoItem[]; label?: string }): ReactElement => {
  const label = labelInput === undefined ? '执行清单' : labelInput
  const { counts } = todoResult(todos)
  return (
    <Collapsible defaultOpen className="my-2 flex flex-col gap-2" aria-label={label}>
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm" className="h-auto justify-start whitespace-normal" aria-label={`折叠或展开${label}`}>
          <ChevronDown data-icon="inline-start" />
          <span>{label}</span>
          <span className="text-muted-foreground" role="status">
            {counts.pending} 待办 · {counts.inProgress} 进行中 · {counts.completed} 已完成
          </span>
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {todos.length ? (
          <Trace className="px-3 text-sm" aria-label={`${label}条目`}>
            {todos.map((item): ReactElement => (
              <TraceLine key={item.content} status={traceStatuses[item.status]} data-todo-status={item.status}>
                <TraceIcon status={traceStatuses[item.status]} />
                <TraceTitle className="flex-1 font-normal break-words whitespace-pre-wrap">{item.content}</TraceTitle>
                <TraceStatus status={traceStatuses[item.status]}>{statuses[item.status]}</TraceStatus>
              </TraceLine>
            ))}
          </Trace>
        ) : (
          <p className="text-muted-foreground px-3 text-sm">清单已清空</p>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}
