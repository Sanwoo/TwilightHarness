import type { ReactElement } from 'react'
import type { CompactionEvent } from '@workspace/shared/tasks'

const sources = { pressure: '自动压力检查', overflow: '溢出恢复', manual: '手动 /compact', 'model-switch': '切换模型' }
const statuses = { running: '正在压缩', completed: '压缩完成', failed: '压缩失败', cancelled: '已取消' }
export const CompactionStatus = ({ event }: { event?: CompactionEvent | undefined }): ReactElement | null =>
  event ? (
    <section aria-label="上下文压缩" role={event.status === 'failed' ? 'alert' : 'status'} className="rounded border px-3 py-2 text-sm">
      <p>
        {statuses[event.status]} · {sources[event.source]}
      </p>
      <p className="text-muted-foreground">
        本地估算 {event.beforeTokens.toLocaleString()} → {event.afterTokens.toLocaleString()} tokens · 摘要 {event.summaries} 次 · 历史 {event.messages} 条 · 工具裁剪 {event.toolResults} 条 · 图片
        offload {event.images} 张
      </p>
      {event.error ? <p>{event.error}</p> : null}
      {event.status === 'running' ? <p>排队输入将在维护结束后继续；可停止当前执行以取消。</p> : null}
    </section>
  ) : null
