import type { ReactElement, ReactNode } from 'react'
import { Button } from '@workspace/ui/components/button'
import type { ConversationDisplayTurn } from '../execution/task-presentation.ts'
import { FileBatchesContext, presentedFileBatches } from './conversation-history-context.ts'
import type { Reader } from './use-conversation-history.ts'

/** Show loading, failure and partial-availability notes above the conversation thread. */
const HistoryStatus = ({ reading }: { reading: Omit<Reader, 'viewport'> }): ReactElement => (
  <>
    {reading.busy ? (
      <p role="status" className="conversation-note">
        正在读取历史记录…
      </p>
    ) : null}
    {reading.error ? (
      <div role="alert" className="conversation-note">
        {reading.error}
        <Button variant="outline" onClick={reading.retry} disabled={reading.busy}>
          重试加载记录
        </Button>
        <Button variant="ghost" onClick={reading.latest} disabled={reading.busy}>
          重新读取最新记录
        </Button>
      </div>
    ) : null}
    {reading.conversation?.unavailable ? <p className="conversation-note">部分记录暂不可用，请检查本机文件访问授权或重新读取。</p> : null}
  </>
)

/** Share paging, reading geometry and failure recovery between parent and addressed child conversations. */
export const ConversationHistoryViewport = ({
  reading,
  viewportRef,
  groups,

  children,
}: {
  reading: Omit<Reader, 'viewport'>
  viewportRef: Reader['viewport']
  groups: ConversationDisplayTurn[]

  children: ReactNode
}): ReactElement => (
  <div
    ref={viewportRef}
    className="conversation-scroll"
    data-following={reading.following}
    tabIndex={0}
    aria-label="对话阅读区域"
    onPointerDownCapture={(event): void => {
      if ((event.target as HTMLElement).closest('.markdown-preview')) reading.pause()
    }}
    onFocusCapture={(event): void => {
      if ((event.target as HTMLElement).closest('.markdown-preview')) reading.pause()
    }}
    onClickCapture={(event): void => {
      if ((event.target as HTMLElement).closest('[data-slot="collapsible-trigger"], [data-read-full-message]')) reading.pause()
    }}
    onScroll={reading.scroll}
  >
    <section aria-label="对话记录" className="conversation-thread">
      {reading.conversation?.page?.hasEarlier ? (
        <Button variant="outline" disabled={reading.busy} onClick={reading.older}>
          加载更早记录
        </Button>
      ) : null}
      <HistoryStatus reading={reading} />
      <FileBatchesContext value={presentedFileBatches(groups.map(({ turn }) => turn.execution?.turnId ?? turn.id))}>{children}</FileBatchesContext>
      {reading.conversation?.page?.hasLater ? (
        <Button variant="outline" onClick={reading.newer} disabled={reading.busy}>
          加载较新记录
        </Button>
      ) : null}
    </section>
  </div>
)
