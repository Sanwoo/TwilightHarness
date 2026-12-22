/** Transport chooser view for adding a new MCP service. */

import type { McpServer } from '@workspace/shared/capabilities'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { ReactElement } from 'react'

const transports: readonly { transport: McpServer['transport']; name: string; meta: string }[] = [
  { transport: 'stdio', name: 'stdio 本地进程', meta: '通过命令启动，适合本机工具' },
  { transport: 'streamable-http', name: 'Streamable HTTP', meta: '连接远程 MCP 服务' },
]

/** Choose between local stdio processes and remote Streamable HTTP services. */
export const McpChooseView = ({ onBack, onChoose }: { onBack: () => void; onChoose: (transport: McpServer['transport']) => void }): ReactElement => (
  <div className="settings-column">
    <section aria-label="连接 MCP 服务" className="settings-view">
      <button type="button" className="settings-back" onClick={onBack}>
        <ChevronLeft aria-hidden="true" />
        <span>MCP 服务</span>
      </button>
      <header className="settings-view-head">
        <h2 className="settings-page-title">连接 MCP 服务</h2>
        <p className="settings-page-subtitle">选择连接方式并填写服务信息。stdio 进程以本机应用权限运行。</p>
      </header>
      <div className="settings-list is-flush">
        {transports.map((item) => (
          <button key={item.transport} type="button" className="settings-service-row" onClick={(): void => onChoose(item.transport)}>
            <span className="settings-service-name">{item.name}</span>
            <span className="settings-row-meta">{item.meta}</span>
            <ChevronRight aria-hidden="true" className="settings-row-chevron" />
          </button>
        ))}
      </div>
    </section>
  </div>
)
