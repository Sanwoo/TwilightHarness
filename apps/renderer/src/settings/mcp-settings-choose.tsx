/** Transport chooser view for adding a new MCP service. */

import type { McpServer } from '@workspace/shared/capabilities'
import type { ReactElement } from 'react'
import { SettingsServiceRow } from './settings-list-row.tsx'
import { SettingsDetailBreadcrumb } from './settings-detail-breadcrumb.tsx'

const transports: readonly { transport: McpServer['transport']; name: string; meta: string }[] = [
  { transport: 'stdio', name: 'stdio 本地进程', meta: '通过命令启动，适合本机工具' },
  { transport: 'streamable-http', name: 'Streamable HTTP', meta: '连接远程 MCP 服务' },
]

/** Choose between local stdio processes and remote Streamable HTTP services. */
export const McpChooseView = ({ onBack, onChoose }: { onBack: () => void; onChoose: (transport: McpServer['transport']) => void }): ReactElement => (
  <div className="settings-column">
    <section aria-label="连接 MCP 服务" className="settings-view">
      <SettingsDetailBreadcrumb items={[{ label: '本机设置' }, { label: 'MCP 服务', onClick: onBack }, { label: '连接 MCP 服务' }]} />
      <header className="settings-view-head">
        <h2 className="settings-page-title">连接 MCP 服务</h2>
        <p className="settings-page-subtitle">选择连接方式并填写服务信息。stdio 进程以本机应用权限运行。</p>
      </header>
      <div className="settings-list is-flush">
        {transports.map((item) => (
          <SettingsServiceRow key={item.transport} name={item.name} description={item.meta} onSelect={(): void => onChoose(item.transport)} />
        ))}
      </div>
    </section>
  </div>
)
