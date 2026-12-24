import type { ReactElement } from 'react'
import { Disclosure } from '@workspace/ui/composites/disclosure'
import type { BuiltinResultTypes } from '../../plugins/builtin-plugin-types.ts'

export const PtcResultCard = ({ value }: { value: BuiltinResultTypes['ptc'] }): ReactElement => {
  const result = value
  return (
    <article aria-label="Node 程序执行结果" className="flex min-w-0 flex-col gap-3 rounded-lg border p-3">
      <p className="font-medium">{result.description}</p>
      <p className="text-muted-foreground text-xs">
        {result.programFormat} · {result.retainsState ? '保留环境' : '独立环境'} · {result.durationMs} ms · 内层工具 {result.toolCalls.completed} 次结算，{result.toolCalls.failed} 次失败
      </p>
      <Disclosure summary="程序" triggerClassName="cursor-pointer text-sm">
        <pre className="mt-2 max-h-80 overflow-auto text-sm break-words whitespace-pre-wrap">
          <code>{result.code}</code>
        </pre>
      </Disclosure>
      <div aria-label="程序输出">
        <pre className="max-h-80 overflow-auto text-sm break-words whitespace-pre-wrap">
          {[...result.logs, ...(result.value === undefined ? [] : [JSON.stringify(result.value, null, 2)])].join('\n') || '无输出'}
        </pre>
      </div>
      {result.error ? (
        <p role="status" className="text-destructive text-sm">
          {result.error.kind} · {result.error.message}
        </p>
      ) : null}
      <p className="text-muted-foreground text-xs">
        {result.dispatched ? '已派发' : '尚未派发'} · {result.sandbox.mode} · {result.sandbox.runner} · {result.sandbox.enforcement}
      </p>
    </article>
  )
}
