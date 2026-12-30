import type { ReactElement } from 'react'
import { Check, ChevronDown, Circle, CircleDot } from 'lucide-react'
import { type TodoItem, todoResult } from '@workspace/shared/tasks'
import { Button } from '@workspace/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@workspace/ui/components/collapsible'

const statuses = { pending: '待办', in_progress: '进行中', completed: '已完成' }
const icons = { pending: Circle, in_progress: CircleDot, completed: Check }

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
          <ul className="flex flex-col gap-2 px-3 text-sm" aria-label={`${label}条目`}>
            {todos.map((item): ReactElement => {
              const Icon = icons[item.status]
              return (
                <li key={item.content} className="flex items-start gap-2" data-todo-status={item.status}>
                  <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">{item.content}</span>
                  <span className="text-muted-foreground shrink-0 text-xs">{statuses[item.status]}</span>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="text-muted-foreground px-3 text-sm">清单已清空</p>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}
