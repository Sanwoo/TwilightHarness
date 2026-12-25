/**
 * Module: renderer/plugins/plugin-manager-add
 * Responsibility: source inspection and install preview view for local directories and registry packages.
 * Boundary: presentational form and inspection summary only; inspect/install IPC and confirmation stay with the controller.
 */
import type { ReactElement } from 'react'
import { BookOpen, Folder, LayoutGrid, Package, Plug, Shield, SlidersHorizontal, Wrench } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { PluginInspection } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import { PluginNotice, PluginViewHeader } from './plugin-manager-parts.tsx'

interface PluginAddProps {
  source: string
  inspection: PluginInspection | null
  disabled: boolean
  onSourceChange: (source: string) => void
  onInspect: () => void
  onInstall: () => void
  onBack: () => void
}

interface ComponentGroup {
  key: string
  label: string
  icon: LucideIcon
  items: string[]
}

const componentGroups = (inspection: PluginInspection): ComponentGroup[] => {
  const { manifest } = inspection
  return [
    { key: 'tools', label: '工具', icon: Wrench, items: manifest.tools },
    { key: 'skills', label: '技能', icon: BookOpen, items: manifest.skills },
    { key: 'settings', label: '设置', icon: SlidersHorizontal, items: manifest.settings },
    { key: 'resources', label: '资源', icon: LayoutGrid, items: manifest.resources },
  ].filter((group) => group.items.length)
}

const InspectionComponents = ({ groups }: { groups: readonly ComponentGroup[] }): ReactElement => (
  <div>
    <p className="plugin-component-title">将安装</p>
    {groups.length ? (
      <div className="plugin-components-grid">
        {groups.map((group) => {
          const Icon = group.icon
          return (
            <div key={group.key} className="plugin-component-cell">
              <div className="plugin-component-head">
                <Icon aria-hidden="true" />
                <span>{group.label}</span>
                <span className="plugin-component-count">{group.items.length}</span>
              </div>
              <div className="plugin-component-items">
                {group.items.map((item) => (
                  <span key={item} className="plugin-chip-outline">
                    {item}
                  </span>
                ))}
              </div>
            </div>
          )
        })}
      </div>
    ) : (
      <p className="plugin-field-help">此来源未声明工具、技能、设置或资源。</p>
    )}
  </div>
)

const InspectionHead = ({ inspection }: { inspection: PluginInspection }): ReactElement => {
  const { manifest } = inspection
  const kind = inspection.kind === 'local' ? '本地目录' : '包注册源'
  return (
    <div className="plugin-inspect-head">
      <span className="plugin-avatar">
        <Package aria-hidden="true" />
      </span>
      <div className="plugin-inspect-title">
        <div className="plugin-title-row">
          <h2 className="plugin-inspect-name">{manifest.id}</h2>
          <span className="plugin-chip">v{manifest.version}</span>
          <span className="plugin-status-line">
            <i className={`plugin-dot is-${inspection.compatible ? 'ok' : 'danger'}`} aria-hidden="true" />
            {inspection.compatible ? '兼容' : '不兼容'}
          </span>
        </div>
        <div className="plugin-inspect-sub">
          {kind} · {inspection.packageName} · ABI {manifest.abiVersion} · {manifest.platforms.join(' / ')}
        </div>
      </div>
    </div>
  )
}

const InspectionFoot = ({
  compatible,
  disabled,
  canInspect,
  onInspect,
  onInstall,
}: {
  compatible: boolean
  disabled: boolean
  canInspect: boolean
  onInspect: () => void
  onInstall: () => void
}): ReactElement => (
  <div className="plugin-inspect-foot">
    <span className="plugin-foot-hint">
      <Shield aria-hidden="true" />
      安装前会请求本机确认
    </span>
    <div className="plugin-foot-actions">
      <Button type="button" variant="ghost" size="sm" className="plugin-btn plugin-btn-sm" disabled={disabled || !canInspect} onClick={onInspect}>
        重新检查
      </Button>
      <Button type="button" size="sm" className="plugin-btn plugin-btn-sm" disabled={disabled || !compatible} onClick={onInstall}>
        安装插件
      </Button>
    </div>
  </div>
)

const InspectionCard = ({
  inspection,
  disabled,
  canInspect,
  onInspect,
  onInstall,
}: {
  inspection: PluginInspection
  disabled: boolean
  canInspect: boolean
  onInspect: () => void
  onInstall: () => void
}): ReactElement => (
  <div className="plugin-inspect-card">
    <div className="plugin-inspect-content">
      <InspectionHead inspection={inspection} />
      <div className="plugin-inspect-body">
        {inspection.compatible ? null : (
          <PluginNotice tone="danger" icon="danger" role="alert">
            <strong>无法安装此来源。</strong>
            {inspection.reason ?? '当前环境与插件不兼容。'}
          </PluginNotice>
        )}
        <div className="plugin-source-box">
          <span>来源</span>
          <code>{inspection.source}</code>
        </div>
        <InspectionComponents groups={componentGroups(inspection)} />
        <p className="plugin-entry-line">
          宿主入口 <code>{inspection.manifest.hostEntry}</code>
          {inspection.manifest.clientEntry ? (
            <>
              {' · '}客户端入口 <code>{inspection.manifest.clientEntry}</code>
            </>
          ) : null}
        </p>
      </div>
    </div>
    <InspectionFoot compatible={inspection.compatible} disabled={disabled} canInspect={canInspect} onInspect={onInspect} onInstall={onInstall} />
  </div>
)

const InspectPlaceholder = (): ReactElement => (
  <div className="plugin-inspect-card">
    <div className="plugin-inspect-empty">
      <span className="plugin-empty-glyph">
        <Plug aria-hidden="true" />
      </span>
      <h2>检查来源后预览安装内容</h2>
      <p>确认版本、兼容性和将安装的组件，再决定是否安装。</p>
      <span className="plugin-empty-hint">在上方填写来源，然后点击「检查来源」开始。</span>
    </div>
  </div>
)

const AddSourceColumn = ({
  source,
  disabled,
  canInspect,
  onSourceChange,
  onInspect,
}: Pick<PluginAddProps, 'source' | 'disabled' | 'onSourceChange' | 'onInspect'> & { canInspect: boolean }): ReactElement => (
  <div className="plugin-add-source">
    <label className="plugin-field" htmlFor="plugin-source">
      <span className="plugin-field-label">安装来源</span>
      <span className="plugin-input-icon">
        <Folder aria-hidden="true" />
        <Input
          id="plugin-source"
          className="plugin-input plugin-mono-input"
          value={source}
          onChange={(event) => onSourceChange(event.target.value)}
          placeholder="绝对目录或包名@版本"
          aria-label="插件安装来源"
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
        />
      </span>
    </label>
    <div className="plugin-source-actions">
      <Button type="button" size="sm" className="plugin-btn" disabled={disabled || !canInspect} onClick={onInspect}>
        检查来源
      </Button>
    </div>
    <p className="plugin-field-help">本地绝对目录，或 npm 包名@版本。检查来源不会安装插件，也不会执行安装脚本。</p>
    <PluginNotice icon="shield">
      <strong>宿主权限提示</strong>
      <p>插件可读取本机文件、运行命令并访问应用宿主能力，不受工作区沙箱隔离。只安装你信任的来源。</p>
    </PluginNotice>
    <ol className="plugin-flow-list" aria-label="安装流程">
      <li>
        <span className="plugin-flow-step">1</span>
        <span>
          <strong>检查来源。</strong>读取清单并校验 ABI、平台与入口。
        </span>
      </li>
      <li>
        <span className="plugin-flow-step">2</span>
        <span>
          <strong>核对安装内容。</strong>确认版本和将安装的工具、技能、设置与资源。
        </span>
      </li>
      <li>
        <span className="plugin-flow-step">3</span>
        <span>
          <strong>本机确认后安装。</strong>安装、更新与移除都由系统原生确认。
        </span>
      </li>
    </ol>
  </div>
)

/** Source entry and inspection preview; all buttons honor operation lock and native confirmation boundaries. */
export const PluginManagerAdd = ({ source, inspection, disabled, onSourceChange, onInspect, onInstall, onBack }: PluginAddProps): ReactElement => {
  const canInspect = Boolean(source.trim())
  return (
    <div className="plugin-page">
      <PluginViewHeader title="添加插件" subtitle="从本地绝对目录或 npm 包名@版本安装。安装前先检查兼容性与将安装的内容。" onBack={onBack} />
      <div className="plugin-add-layout">
        <AddSourceColumn source={source} disabled={disabled} canInspect={canInspect} onSourceChange={onSourceChange} onInspect={onInspect} />
        <div aria-live="polite">
          {inspection ? <InspectionCard inspection={inspection} disabled={disabled} canInspect={canInspect} onInspect={onInspect} onInstall={onInstall} /> : <InspectPlaceholder />}
        </div>
      </div>
    </div>
  )
}
